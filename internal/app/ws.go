package app

// The /ws push channel: state and agent_status pushes to every client, plus per-client
// pane and transcript watches.
//
// Each connection has its own sender goroutine behind a bounded queue (coder/websocket
// writes block until written). A client that stops reading until its queue fills is
// dropped; the phone reconnects and gets the latest state.
//
// broadcastState reads the client's latest published State, builds the message,
// dedupes it and queues it to every client under one lock (bmu), so an older state
// can't be queued after a newer one. It calls the account cache's Refresh under bmu;
// the cache calls its onChange (broadcastState again) with no lock of its own held,
// so the two locks are only ever taken in that order.

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/coder/websocket"
	"github.com/y011d4/herdr-yoicks/internal/account"
	"github.com/y011d4/herdr-yoicks/internal/herdr"
	"github.com/y011d4/herdr-yoicks/internal/httpapi"
	"github.com/y011d4/herdr-yoicks/internal/model"
	"github.com/y011d4/herdr-yoicks/internal/notify"
	"github.com/y011d4/herdr-yoicks/internal/transcript"
)

const (
	wsReadLimit               = 64 * 1024 // the only expected inbound message is a small ping
	wsSendQueue               = 256
	paneWatchInterval         = 800 * time.Millisecond // server-side poll rate for a watched pane
	transcriptWatchInterval   = time.Second            // poll rate for a watched chat transcript
	transcriptResolveInterval = 5 * time.Second        // re-resolve the session id at most this often
)

func (s *server) serveUpgrade(w http.ResponseWriter, r *http.Request, pathname string) {
	if pathname != "/ws" {
		w.WriteHeader(http.StatusNotFound)
		return
	}
	tok, scoped := httpapi.ExtractToken(r), ""
	if !httpapi.VerifyToken(tok) {
		if scoped = s.deskOfToken(tok); scoped == "" { // a Desk-scoped token: its Desk's slice (desktoken.go)
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
	}
	conn, err := websocket.Accept(w, r, &websocket.AcceptOptions{
		// The Origin isn't checked: /ws needs the token, which
		// another site's page doesn't have, and a check would break a reverse proxy
		// that rewrites Host (config's public_url). Despite the name this has nothing
		// to do with TLS.
		InsecureSkipVerify: true,
		Subprotocols:       []string{httpapi.WSProtocol}, // the web UI's token rides beside it (httpapi.ExtractToken)
		// permessage-deflate: pane_output resends the whole screen (~9 KB) on every
		// change and consecutive screens are near-identical, so context takeover cuts
		// a busy pane view ~40x.
		CompressionMode:      websocket.CompressionContextTakeover,
		CompressionThreshold: 1024,
	})
	if err != nil {
		return
	}
	conn.SetReadLimit(wsReadLimit) // a bigger message closes the connection with 1009
	ctx, cancel := context.WithCancel(context.Background())
	c := &wsClient{srv: s, conn: conn, ctx: ctx, cancel: cancel, queue: make(chan []byte, wsSendQueue), desk: scoped}
	if scoped != "" {
		c.token = *tok
	}
	s.addClient(c)
	go c.sendLoop()
	defer func() {
		s.bmu.Lock()
		delete(s.clients, c)
		s.bmu.Unlock()
		c.mu.Lock()
		c.stopPaneWatch()
		c.stopTranscriptWatch()
		c.mu.Unlock()
		cancel()
		conn.CloseNow()
	}()
	for {
		_, data, err := conn.Read(ctx)
		if err != nil {
			return
		}
		c.handle(data)
	}
}

// addClient registers c and queues it the current state, under the broadcast lock so
// no broadcast can come between (and arrive before) them.
func (s *server) addClient(c *wsClient) {
	s.bmu.Lock()
	defer s.bmu.Unlock()
	s.clients[c] = struct{}{}
	if st := s.state(); st != nil {
		cs := s.clientState(st)
		if c.desk != "" {
			cs = deskSlice(c.desk, cs)
		}
		if msg, err := model.MarshalRaw(model.WsStateMessage{Type: "state", State: cs}); err == nil {
			c.lastState = msg
			c.queueMsg(msg)
		}
	}
}

// broadcastState pushes the latest state to every client unless it is the same as
// the last one pushed. Focus churn in the TUI makes frequent no-op updates. The
// baseline moves even with no client connected, so a client that connects during a
// lull isn't left stale when the state later returns to an earlier value (its first
// state came straight from the current one).
func (s *server) broadcastState() {
	s.bmu.Lock()
	defer s.bmu.Unlock()
	st := s.state()
	if st == nil {
		return
	}
	var agentPanes []string
	for id, p := range st.Panes() {
		if p.Agent != nil {
			agentPanes = append(agentPanes, id)
		}
	}
	accounts := s.accounts.Accounts() // before Refresh drops a pane whose agent is gone: an ended worker's Desk
	s.accounts.Refresh(agentPanes)
	var modelPanes []string
	for _, id := range agentPanes {
		// a Claude session (its transcript has the model; none yet: looked up once it comes) or Codex
		if a := st.Pane(id).Agent; a.Session != "" || account.IsCodex(a) {
			modelPanes = append(modelPanes, id)
		}
	}
	s.models.Refresh(modelPanes)
	s.noteEnded(st, accounts)
	for _, h := range s.headless { // a worker gone ends its watch; a Desk past its threshold may compact itself
		h.dropGone(st)
		h.autoCompact(deskWorking(st, accounts, h.account(), h.watched()))
	}
	s.purposes.Prune(st, model.NowMs()) // and its purpose
	cs := s.clientState(st)
	msg, err := model.MarshalRaw(model.WsStateMessage{Type: "state", State: cs})
	if err != nil || bytes.Equal(msg, s.lastState) {
		return
	}
	s.lastState = msg
	sliced := map[string][]byte{} // a Desk-scoped client's: its Desk's slice, made once per Desk, sent when it changed
	for c := range s.clients {
		if c.desk == "" {
			c.queueMsg(msg)
			continue
		}
		m, ok := sliced[c.desk]
		if !ok {
			m, _ = model.MarshalRaw(model.WsStateMessage{Type: "state", State: deskSlice(c.desk, cs)})
			sliced[c.desk] = m
		}
		if m != nil && !bytes.Equal(m, c.lastState) {
			c.lastState = m
			c.queueMsg(m)
		}
	}
}

// deskWorking is whether one of a Desk's workers may be working (blocked, idle or done isn't): an agent of its account,
// one whose account isn't looked up yet (absent from accounts: it may be its own; nil is one it couldn't tell), or one
// it watches.
func deskWorking(st *model.State, accounts map[string]*string, account string, watched []string) bool {
	for id, p := range st.Panes() {
		if p.Agent == nil || p.Agent.Status != "working" {
			continue
		}
		if a, known := accounts[id]; !known || a != nil && *a == account || slices.Contains(watched, id) {
			return true
		}
	}
	return false
}

func (s *server) broadcastAgentStatus(change model.StatusChange, st *model.State) {
	s.noteBlocked(change, st)
	s.bmu.Lock()
	defer s.bmu.Unlock()
	if len(s.clients) == 0 {
		return
	}
	msg, err := model.MarshalRaw(notify.StatusMessage(change, st))
	if err != nil {
		return
	}
	accounts := s.accounts.Accounts()
	for c := range s.clients {
		if c.desk == "" || s.deskSees(c.desk, change.PaneID, accounts) {
			c.queueMsg(msg)
		}
	}
}

// ── one connection ───────────────────────────────────────────────────────────

type wsClient struct {
	srv    *server
	conn   *websocket.Conn
	ctx    context.Context // done once the connection is finished with
	cancel context.CancelFunc
	queue  chan []byte
	// a Desk-scoped token's: its Desk and the token (dropRevoked looks at it again), "" for the full token's. lastState,
	// under the server's bmu, is the last state it was sent, as a Desk's slice may not change when the state does
	desk, token string
	lastState   []byte

	// mu guards the watches: a poll queues its result only while its watch is still
	// the current one (its generation)
	mu            sync.Mutex
	paneGen       int
	paneStop      context.CancelFunc
	transcriptGen int
	transcriptEnd context.CancelFunc
}

func (c *wsClient) sendLoop() {
	for {
		select {
		case <-c.ctx.Done():
			return
		case msg := <-c.queue:
			if c.conn.Write(c.ctx, websocket.MessageText, msg) != nil {
				c.cancel()
				return
			}
		}
	}
}

// queueMsg queues msg, or drops the connection when its queue is full.
func (c *wsClient) queueMsg(msg []byte) (queued bool) {
	select {
	case c.queue <- msg:
		return true
	default:
		c.cancel() // the read loop then ends and cleans up
		return false
	}
}

func (c *wsClient) send(v any) {
	if msg, err := model.MarshalRaw(v); err == nil {
		c.queueMsg(msg)
	}
}

func (c *wsClient) handle(data []byte) {
	var msg map[string]any
	if json.Unmarshal(data, &msg) != nil {
		return
	}
	paneID, hasPane := msg["paneId"].(string)
	switch msg["type"] {
	case "ping":
		c.send(model.WsPongMessage{Type: "pong"})
	case "watch_pane":
		if hasPane && c.desk == "" { // a Desk-scoped token watches no pane's screen
			c.watchPane(paneID)
		}
	case "unwatch_pane":
		c.mu.Lock()
		c.stopPaneWatch()
		c.mu.Unlock()
	case "watch_transcript":
		if hasPane {
			c.watchTranscript(paneID)
		}
	case "unwatch_transcript":
		c.mu.Lock()
		c.stopTranscriptWatch()
		c.mu.Unlock()
	}
}

// every runs poll now, then again interval after each look ends, until ctx ends or poll
// returns false: a slow look never piles up.
func every(ctx context.Context, clock clock, interval time.Duration, poll func() bool) {
	for poll() {
		select {
		case <-ctx.Done():
			return
		case <-clock.After(interval):
		}
		if ctx.Err() != nil { // ended as the tick came: no look after the end
			return
		}
	}
}

// ── pane watch ───────────────────────────────────────────────────────────────

// stopPaneWatch ends the pane watch; c.mu held.
func (c *wsClient) stopPaneWatch() {
	c.paneGen++
	if c.paneStop != nil {
		c.paneStop()
		c.paneStop = nil
	}
}

// watchPane polls the pane server-side over the cheap unix socket while the client
// views it, and pushes its screen only when that changed: near-real-time keypress
// echo without client-side fast polling.
func (c *wsClient) watchPane(paneID string) {
	c.mu.Lock()
	c.stopPaneWatch()
	if strings.HasPrefix(paneID, "hl:") { // a headless orchestrator has no screen to read
		c.mu.Unlock()
		return
	}
	gen := c.paneGen
	ctx, stop := context.WithCancel(c.ctx)
	c.paneStop = stop
	c.mu.Unlock()
	var last *model.WsPaneOutputMessage // the last screen pushed
	go every(ctx, c.srv.clock, paneWatchInterval, func() bool { return c.pollPane(gen, paneID, &last) })
}

// pollPane is one look at the watched pane; false once the watch is over.
func (c *wsClient) pollPane(gen int, paneID string, last **model.WsPaneOutputMessage) bool {
	// Fresh scroll metadata (pane.get) sizes the screen read and drives the app-scroll
	// decision; if that fails the visible screen still goes out, with the last
	// decision (or false).
	info, infoErr := herdr.GetPane(c.srv.rpc, paneID)
	params := map[string]any{"pane_id": paneID, "source": "visible", "lines": 200, "format": "ansi"}
	herdr.ScreenRead(params, info)
	raw, err := c.srv.rpc("pane.read", params)
	if err != nil {
		c.mu.Lock()
		defer c.mu.Unlock()
		if c.paneGen != gen {
			return false
		}
		// A transient error must not end the watch (the client only falls back to HTTP
		// polling when the socket drops), but a pane gone from the state is gone for
		// good: stop, and tell the client to leave.
		if st := c.srv.state(); st != nil && st.Pane(paneID) == nil {
			c.stopPaneWatch()
			c.send(model.WsPaneGoneMessage{Type: "pane_gone", PaneID: paneID})
			return false
		}
		return true
	}
	var res struct {
		Read *struct {
			Text string `json:"text"`
		} `json:"read"`
	}
	json.Unmarshal(raw, &res)
	ansi := ""
	if res.Read != nil {
		ansi = res.Read.Text
	}
	appScroll := *last != nil && (*last).AppScroll
	if infoErr == nil {
		appScroll = herdr.AppScroll(info, ansi)
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.paneGen != gen {
		return false
	}
	if *last == nil || (*last).Ansi != ansi || (*last).AppScroll != appScroll {
		*last = &model.WsPaneOutputMessage{Type: "pane_output", PaneID: paneID, Ansi: ansi, AppScroll: appScroll}
		c.send(*last)
	}
	return true
}

// ── transcript watch ─────────────────────────────────────────────────────────

// stopTranscriptWatch ends the transcript watch; c.mu held.
func (c *wsClient) stopTranscriptWatch() {
	c.transcriptGen++
	if c.transcriptEnd != nil {
		c.transcriptEnd()
		c.transcriptEnd = nil
	}
}

// transcriptWatch is one transcript watch's own state.
type transcriptWatch struct {
	sessionID *string // nil: not resolved yet; "": last resolved unavailable
	file      string
	cursor    int64
	resolveAt time.Time // last session-id resolution
}

// watchTranscript tails the pane's JSONL transcript while the client views it in chat
// mode and pushes new TimelineItems. The session id is re-resolved (pane.get + a
// projects-dir scan) only every 5 s, to catch a mid-session reset (/clear: a new
// session file); the resolved file is tailed cheaply on every tick.
func (c *wsClient) watchTranscript(paneID string) {
	c.mu.Lock()
	c.stopTranscriptWatch()
	gen := c.transcriptGen
	ctx, stop := context.WithCancel(c.ctx)
	c.transcriptEnd = stop
	c.mu.Unlock()
	tw := &transcriptWatch{}
	go every(ctx, c.srv.clock, transcriptWatchInterval, func() bool { return c.pollTranscript(gen, paneID, tw) })
}

func (c *wsClient) pollTranscript(gen int, paneID string, tw *transcriptWatch) bool {
	current := func() bool { return c.transcriptGen == gen } // c.mu held
	if now := c.srv.clock.Now(); now.Sub(tw.resolveAt) >= transcriptResolveInterval {
		tw.resolveAt = now
		// a Desk-scoped token's, each time: a transcript it may not read (any more) is one not there
		var sessionID, file string
		var err error
		if c.desk == "" {
			sessionID, file, err = c.srv.resolvePaneTranscript(paneID)
		} else if c.srv.deskReads(c.desk, paneID) {
			sessionID, file, err = c.srv.deskResolve(c.desk)(paneID)
		}
		c.mu.Lock()
		defer c.mu.Unlock()
		if !current() {
			return false
		}
		if err != nil {
			return true // transient: retried at the next resolve
		}
		if sessionID == "" || file == "" {
			// not a claude pane, or its transcript isn't on this host: tell the client
			// once so it falls back to the terminal
			if tw.sessionID == nil || *tw.sessionID != "" {
				tw.sessionID, tw.file = new(""), ""
				c.send(model.WsTranscriptItemsMessage{Type: "transcript_items", PaneID: paneID, Available: false, Reset: true, Items: []model.TimelineItem{}})
			}
			return true
		}
		if tw.sessionID == nil || *tw.sessionID != sessionID || tw.file != file {
			// the first resolve for this session (or a mid-session switch): the tail
			tw.sessionID, tw.file = &sessionID, file
			t := transcript.ReadTail(file, transcriptInitialItems)
			tw.cursor = t.Cursor
			c.send(model.WsTranscriptItemsMessage{Type: "transcript_items", PaneID: paneID, Available: true,
				SessionID: &sessionID, Items: t.Items, Cursor: t.Cursor, Reset: true})
			return true
		}
		return c.tailTranscript(paneID, tw)
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if !current() {
		return false
	}
	return c.tailTranscript(paneID, tw)
}

// tailTranscript pushes what was appended to the resolved file since the cursor; c.mu held.
func (c *wsClient) tailTranscript(paneID string, tw *transcriptWatch) bool {
	if tw.file == "" || tw.sessionID == nil || *tw.sessionID == "" {
		return true
	}
	ch := transcript.ReadFrom(tw.file, tw.cursor, transcriptInitialItems)
	tw.cursor = ch.Cursor
	if ch.Reset || len(ch.Items) > 0 {
		c.send(model.WsTranscriptItemsMessage{Type: "transcript_items", PaneID: paneID, Available: true,
			SessionID: tw.sessionID, Items: ch.Items, Cursor: ch.Cursor, Reset: ch.Reset})
	}
	return true
}
