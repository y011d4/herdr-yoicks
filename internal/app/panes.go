package app

import (
	"encoding/json"
	"math"
	"net/http"
	"slices"
	"strings"

	"github.com/y011d4/herdr-yoicks/internal/account"
	"github.com/y011d4/herdr-yoicks/internal/herdr"
	"github.com/y011d4/herdr-yoicks/internal/httpapi"
	"github.com/y011d4/herdr-yoicks/internal/model"
	"github.com/y011d4/herdr-yoicks/internal/question"
	"github.com/y011d4/herdr-yoicks/internal/transcript"
	"github.com/y011d4/herdr-yoicks/internal/worker"
)

// paneRoute is /api/panes/:id/:action.
func (s *server) paneRoute(w http.ResponseWriter, r *http.Request, m []string) {
	paneID, ok := httpapi.DecodePathSegment(m[1])
	if !ok {
		httpapi.JSONError(w, http.StatusBadRequest, "invalid_params", "malformed pane id")
		return
	}
	action := m[2]
	if action != "transcript" && noHeadlessPane(w, paneID) {
		return
	}
	method := r.Method
	switch {
	case action == "read" && method == "GET":
		s.readPane(w, r, paneID)
	case action == "input" && method == "POST":
		s.inputPane(w, r, paneID)
	case action == "focus" && method == "POST":
		if _, err := s.rpc("pane.focus", map[string]any{"pane_id": paneID}); err != nil {
			httpapi.HerdrFailure(w, err)
			return
		}
		httpapi.JSONOK(w, httpapi.OKWith(struct{}{}))
	case action == "scroll" && method == "POST":
		s.scrollPane(w, r, paneID)
	case action == "transcript" && method == "GET":
		s.paneTranscript(w, r, paneID)
	case action == "question" && method == "GET":
		s.paneQuestion(w, paneID)
	case action == "answer" && method == "POST":
		s.answerPane(w, r, paneID)
	case action == "rename" && method == "POST":
		body := httpapi.ReadBody(w, r)
		if body == nil {
			return
		}
		out, err := worker.Rename(s.rpc, paneID, model.JSField(body, "name"))
		if err != nil {
			httpapi.SendError(w, err)
			return
		}
		// herdr emits no rename event the bridge subscribes to, so re-snapshot to push
		// the new name to /api/state + WS clients (best-effort)
		_ = s.client.Refresh()
		httpapi.JSONOK(w, httpapi.OKWith(out))
	default:
		httpapi.JSONError(w, http.StatusNotFound, "not_found", "unknown pane endpoint")
	}
}

var readSources = []string{"visible", "recent", "recent_unwrapped", "detection"}

func (s *server) readPane(w http.ResponseWriter, r *http.Request, paneID string) {
	q := r.URL.RawQuery
	source := model.FirstNonEmpty(httpapi.QueryParam(q, "source"), "visible")
	linesParam := httpapi.QueryParam(q, "lines")
	format := model.FirstNonEmpty(httpapi.QueryParam(q, "format"), "text")
	// enums are checked here: herdr drops the connection without a response on an
	// invalid request variant (an opaque "connection closed"), so answer a clear 400
	if !slices.Contains(readSources, source) {
		httpapi.JSONError(w, http.StatusBadRequest, "invalid_params", "invalid source: "+source)
		return
	}
	if format != "text" && format != "ansi" {
		httpapi.JSONError(w, http.StatusBadRequest, "invalid_params", "invalid format: "+format)
		return
	}
	params := map[string]any{"pane_id": paneID, "source": source, "format": format}
	if linesParam != "" {
		lines := model.JSParseInt(linesParam) // NaN reads as -1
		if lines < 0 {
			httpapi.JSONError(w, http.StatusBadRequest, "invalid_params", "invalid lines: "+linesParam)
			return
		}
		params["lines"] = lines
	}
	if httpapi.QueryParam(q, "strip_ansi") == "true" {
		params["strip_ansi"] = true
	}
	var info *herdr.PaneInfo
	if source == "visible" {
		info, _ = herdr.GetPane(s.rpc, paneID) // best-effort
		herdr.ScreenRead(params, info)
	}
	raw, err := s.rpc("pane.read", params)
	if err != nil {
		httpapi.HerdrFailure(w, err)
		return
	}
	text := model.PaneReadText(raw)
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
		out["appScroll"] = herdr.AppScroll(info, str)
	}
	httpapi.JSONOK(w, out)
}

func (s *server) inputPane(w http.ResponseWriter, r *http.Request, paneID string) {
	body := httpapi.ReadBody(w, r)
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
			httpapi.JSONError(w, http.StatusBadRequest, "invalid_params", "keys must be an array of strings")
			return
		}
	}
	text, hasText := body["text"]
	if _, ok := text.(string); text != nil && !ok {
		httpapi.JSONError(w, http.StatusBadRequest, "invalid_params", "text must be a string")
		return
	}
	for _, f := range []string{"enter", "clear"} {
		if v, ok := body[f]; ok {
			if _, isBool := v.(bool); !isBool {
				httpapi.JSONError(w, http.StatusBadRequest, "invalid_params", f+" must be a boolean")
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
			httpapi.JSONError(w, http.StatusBadRequest, "invalid_params", "press must be a single digit")
			return
		}
		expect, hasExpect := body["expect_prompt"]
		expected, isString := expect.(string)
		if hasExpect && !isString {
			httpapi.JSONError(w, http.StatusBadRequest, "invalid_params", "expect_prompt must be a string")
			return
		}
		if _, busy := s.answering.LoadOrStore(paneID, true); busy {
			httpapi.JSONError(w, http.StatusConflict, "answer_in_progress", "another answer is being typed into this pane")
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
				httpapi.HerdrFailure(w, err)
				return
			}
			if live != expected {
				httpapi.JSONError(w, http.StatusConflict, "prompt_changed", "the prompt changed before the answer was sent")
				return
			}
			shown = p
		}
		if _, err := s.rpc("pane.send_text", map[string]any{"pane_id": paneID, "text": digit}); err != nil {
			httpapi.HerdrFailure(w, err)
			return
		}
		s.notePrompt(paneID, shown, digit) // (none without the prompt it answers)
		httpapi.JSONOK(w, httpapi.OKWith(struct{}{}))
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
		if _, err := s.rpc("pane.send_text", map[string]any{"pane_id": paneID, "text": worker.ComposerClear}); err != nil {
			httpapi.HerdrFailure(w, err)
			return
		}
	}
	if _, err := s.rpc("pane.send_input", params); err != nil {
		httpapi.HerdrFailure(w, err)
		return
	}
	httpapi.JSONOK(w, httpapi.OKWith(struct{}{}))
}

// scrollPane scrolls a full-screen app's own view (claude etc.) with real SGR mouse
// wheel events. They go through pane.send_text as raw bytes: send_input wraps text
// in bracketed paste when the app enables it, and the app then discards them.
func (s *server) scrollPane(w http.ResponseWriter, r *http.Request, paneID string) {
	body := httpapi.ReadBody(w, r)
	if body == nil {
		return
	}
	direction := model.JSField(body, "direction")
	d, _ := direction.(string)
	wheel := map[string]string{"up": "\u001b[<64;10;5M", "down": "\u001b[<65;10;5M"}[d]
	if wheel == "" {
		httpapi.JSONError(w, http.StatusBadRequest, "invalid_params", "invalid direction: "+model.JSString(direction))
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
		httpapi.HerdrFailure(w, err)
		return
	}
	httpapi.JSONOK(w, httpapi.OKWith(struct{}{}))
}

const transcriptInitialItems = 300 // last-N items sent on an initial chat load

// resolvePaneTranscript locates a pane's Claude Code transcript from its session id
// and cwd (pane.get). "" for both only when the lookup worked and proves the pane
// isn't a claude session or its transcript isn't on this host (chat unavailable); a
// herdr RPC failure is an error instead, so callers retry and keep their view rather
// than mistake a flaky pane.get for "no transcript".
//
// removed is the lines of it no reader shows (a Desk's, taken back: headlessRunner.chat, whose id is not the session's own).
func (s *server) resolvePaneTranscript(paneID string) (sessionID, file string, removed []string, err error) {
	// a headless orchestrator's: its session, in its account's projects, from its dir
	if name, ok := strings.CutPrefix(paneID, "hl:"); ok {
		h := s.headless[name]
		if h == nil || h.session() == "" {
			return "", "", nil, nil
		}
		sessionID, removed = h.chat()
		return sessionID, h.transcriptFile(), removed, nil
	}
	p, err := herdr.GetPane(s.rpc, paneID)
	if err != nil {
		return "", "", nil, err
	}
	if p == nil || p.AgentSession == nil {
		return "", "", nil, nil
	}
	source, _ := p.AgentSession.Source.(string)
	sessionID, _ = p.AgentSession.Value.(string)
	if !strings.HasPrefix(source, "herdr:claude") || sessionID == "" {
		return "", "", nil, nil
	}
	cwd := model.FirstNonEmpty(p.ForegroundCwd, p.Cwd)
	// the safe filesystem roots first (default + ~/.config/claude/*; the web UI is no account's): no process
	// environment read in the common case
	file = transcript.Resolve(sessionID, cwd, transcript.DefaultRoots())
	// last resort: follow the pane's claude to a non-standard CLAUDE_CONFIG_DIR via /proc
	if file == "" {
		roots, err := s.claudeConfigRoots(paneID)
		if err != nil {
			return "", "", nil, err
		}
		if len(roots) > 0 {
			file = transcript.Resolve(sessionID, cwd, roots)
		}
	}
	return sessionID, file, nil, nil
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
	sessionID, file, removed, err := s.resolvePaneTranscript(paneID)
	if err != nil {
		// transient: an error, NOT available:false, so the client retries and keeps its view
		httpapi.HerdrFailure(w, err)
		return
	}
	if sessionID == "" || file == "" {
		httpapi.JSONOK(w, struct {
			Available bool `json:"available"`
		}{false})
		return
	}
	q := r.URL.RawQuery
	after := int64(-1) // NaN
	if a := httpapi.QueryParam(q, "after"); a != "" {
		after = int64(model.JSParseInt(a))
	}
	if httpapi.QueryParam(q, "session") == sessionID && after >= 0 {
		// reset when `after` is too far behind: a rebuilt tail the client replaces
		c := transcript.ReadFrom(file, after, transcriptInitialItems, removed...)
		httpapi.JSONOK(w, struct {
			Available bool                 `json:"available"`
			SessionID string               `json:"sessionId"`
			Items     []model.TimelineItem `json:"items"`
			Cursor    int64                `json:"cursor"`
			Reset     bool                 `json:"reset"`
		}{true, sessionID, c.Items, c.Cursor, c.Reset})
		return
	}
	t := transcript.ReadTail(file, transcriptInitialItems, removed...)
	httpapi.JSONOK(w, struct {
		Available bool                 `json:"available"`
		SessionID string               `json:"sessionId"`
		Items     []model.TimelineItem `json:"items"`
		Cursor    int64                `json:"cursor"`
		Reset     bool                 `json:"reset"`
		Truncated bool                 `json:"truncated"`
	}{true, sessionID, t.Items, t.Cursor, true, t.Truncated})
}

// paneModel is an agent pane's model ("" when not known). A Claude pane's is its transcript's last
// reply's (claudeReply). A Codex pane's is what it was started on (account.PaneCodexModel). Any other agent has none.
func (s *server) paneModel(paneID string) (string, error) {
	st := s.state()
	if st == nil {
		return "", nil
	}
	if p := st.Pane(paneID); p != nil && p.Agent != nil && account.IsCodex(p.Agent) {
		return account.PaneCodexModel(s.rpc, paneID)
	}
	m, _ := s.claudeReply(st, paneID, s.accounts.Accounts()[paneID])
	return m, nil
}

// claudeReply is the model and the Claude Code version of a Claude pane's newest reply (transcript.LastReply; "" when it
// has no transcript here or no reply yet, or isn't a Claude pane): its session and cwd are the State's and its account's
// projects root (acct, nil: not known, so the default roots) the accounts cache's, so it asks herdr nothing.
func (s *server) claudeReply(st *model.State, paneID string, acct *string) (modelID, version string) {
	p := st.Pane(paneID)
	if p == nil || p.Agent == nil || p.Agent.Session == "" || account.IsCodex(p.Agent) {
		return "", ""
	}
	var roots []string
	if acct != nil {
		roots = []string{*acct}
	} else {
		roots = transcript.DefaultRoots()
	}
	cwd := "" // none: the session is looked for in every project dir
	if p.Cwd != nil {
		cwd = *p.Cwd
	}
	if file := transcript.Resolve(p.Agent.Session, cwd, roots); file != "" {
		return transcript.LastReply(file)
	}
	return "", ""
}
