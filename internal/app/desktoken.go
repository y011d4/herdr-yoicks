package app

// A Desk-scoped token (yoicks desk-token; its SHA-256 in the Desk's state/, httpapi.DeskTokenFile): beside the full
// token, it reaches only its Desk's slice of the API: the state and WS (its Desk's view, the panes of its account's
// agents), the transcripts of its Desk and those agents, and its Desk's send, text only. Anything else is refused
// before it does anything (403): a route is reached only once listed here.

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"

	"github.com/y011d4/herdr-yoicks/internal/account"
	"github.com/y011d4/herdr-yoicks/internal/httpapi"
	"github.com/y011d4/herdr-yoicks/internal/model"
)

var (
	deskTranscriptPath = regexp.MustCompile(`^/api/panes/([^/]+)/transcript$`)
	deskSendPath       = regexp.MustCompile(`^/api/orchestrators/([^/]+)/(send)$`)
)

// deskOfToken is the Desk whose scoped token tok is, "" for none. Its hash is read at each look, so a new token (a
// rotation) or the file's removal (a revocation) holds at once.
func (s *server) deskOfToken(tok *string) string {
	if tok == nil || *tok == "" {
		return ""
	}
	for _, d := range s.cfg.Orchestrators {
		if b, err := os.ReadFile(d.StateFile(httpapi.DeskTokenFile)); err == nil && httpapi.DeskTokenMatches(tok, b) {
			return d.Name
		}
	}
	return ""
}

// serveDesk answers a request made with Desk name's scoped token: only what is listed here, the rest a 403.
func (s *server) serveDesk(w http.ResponseWriter, r *http.Request, name, pathname string) {
	send := deskSendPath.FindStringSubmatch(pathname)
	switch {
	case r.Method == "GET" && pathname == "/api/state":
		st := s.state()
		if st == nil {
			httpapi.JSONError(w, http.StatusBadGateway, "unavailable", "herdr not connected")
			return
		}
		httpapi.JSONOK(w, deskSlice(name, s.clientState(st)))
		return
	case r.Method == "GET" && deskTranscriptPath.MatchString(pathname):
		if id, ok := httpapi.DecodePathSegment(deskTranscriptPath.FindStringSubmatch(pathname)[1]); ok && s.deskReads(name, id) {
			s.paneTranscript(w, r, id, s.deskResolve(name))
			return
		}
	case r.Method == "POST" && send != nil:
		if n, ok := httpapi.DecodePathSegment(send[1]); ok && n == name {
			raw := httpapi.ReadBodyRaw(w, r)
			if raw == nil {
				return
			}
			// text alone: no images, and no answer to its open question (question, answers), which is the user's; and a
			// message, not a command (a slash command, /compact say, or a ! line), as deskText has it for a Desk's agents
			var body map[string]json.RawMessage
			var text string
			if json.Unmarshal(raw, &body) == nil && len(body) == 1 && json.Unmarshal(body["text"], &text) == nil &&
				!strings.HasPrefix(strings.TrimSpace(text), "/") && !strings.HasPrefix(strings.TrimSpace(text), "!") {
				r.Body = io.NopCloser(bytes.NewReader(raw))
				s.headlessRoute(w, r, send)
				return
			}
		}
	}
	httpapi.JSONError(w, http.StatusForbidden, "forbidden", "a Desk-scoped token reaches only its Desk's state, transcripts and text messages")
}

// deskSlice is what a Desk-scoped token sees of the state: its Desk's view, and the panes of its account's agents (the
// view's Agents) in their tabs and workspaces, with their purposes and models. Nothing of the other Desks or panes, the
// configuration, the Claude Code check or crit.
func deskSlice(name string, full model.ClientState) model.ClientState {
	out := model.ClientState{Orchestrators: []model.OrchestratorView{}, Purposes: map[string]string{}, Models: map[string]string{},
		Version: full.Version, ConfigStale: []string{}, CritReviews: []model.CritReviewView{}}
	var agents []string
	if i := slices.IndexFunc(full.Orchestrators, func(v model.OrchestratorView) bool { return v.Name == name }); i >= 0 {
		out.Orchestrators = append(out.Orchestrators, full.Orchestrators[i])
		agents = full.Orchestrators[i].Agents
	}
	out.State = full.State.Only(agents)
	for _, id := range agents {
		if p, ok := full.Purposes[id]; ok {
			out.Purposes[id] = p
		}
		if m, ok := full.Models[id]; ok {
			out.Models[id] = m
		}
	}
	return out
}

// deskSees is whether Desk name's scoped token hears of paneID's status: its own (hl:<name>), or an agent the account
// cache puts under its account, as its view's Agents.
func (s *server) deskSees(name, paneID string, accounts map[string]*string) bool {
	if strings.HasPrefix(paneID, "hl:") {
		return paneID == "hl:"+name
	}
	a := accounts[paneID]
	return a != nil && *a == s.headless[name].account()
}

// deskReads is whether Desk name's scoped token may read paneID's transcript: its own (hl:<name>), or an agent's that
// runs under its account now, looked up afresh as its own tools do (worker.OwnPane); one it can't tell is refused.
func (s *server) deskReads(name, paneID string) bool {
	if strings.HasPrefix(paneID, "hl:") {
		return paneID == "hl:"+name
	}
	own := s.headless[name].account()
	theirs, _ := account.OfPane(s.rpc, paneID)
	return own != "" && theirs == own
}

// deskResolve is resolvePaneTranscript for Desk name's scoped token: a transcript found outside its account's projects
// is none, whichever process the pane's account was told by (deskReads goes by the pane's foreground process, which a
// wrapper script may stand in for).
func (s *server) deskResolve(name string) func(string) (string, string, error) {
	root := s.headless[name].account() + string(filepath.Separator)
	return func(paneID string) (string, string, error) {
		sessionID, file, err := s.resolvePaneTranscript(paneID)
		if err != nil || !strings.HasPrefix(file, root) {
			return "", "", err
		}
		return sessionID, file, nil
	}
}

// dropRevoked closes the WS of each Desk-scoped token no longer valid (a new one made, or revoked), at the minute's
// look: its requests are refused at once.
func (s *server) dropRevoked() {
	s.bmu.Lock()
	defer s.bmu.Unlock()
	for c := range s.clients {
		if c.desk != "" && s.deskOfToken(&c.token) != c.desk {
			c.cancel()
		}
	}
}
