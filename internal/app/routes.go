package app

// The bridge's HTTP server: the REST routes under /api, /healthz, a review's page (internal/review), a worker's
// (pages.go) and the web UI's files (internal/httpapi). The /ws push channel is in ws.go.
//
// Concurrency: handlers run on their own goroutines. What they share is either read-only (the config), atomic (the
// herdr client's published State) or locked (the pane profile store, the account cache, the WS client set).

import (
	"net/http"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/y011d4/herdr-yoicks/internal/desk"
	"github.com/y011d4/herdr-yoicks/internal/httpapi"
)

// requestTimeout is the time a whole request has to arrive.
const requestTimeout = 5 * time.Minute

// route is one of the API's: its method ("" any) and its path, either exact or a pattern whose groups, still
// percent-encoded, are m[1:] (an id segment is any non-slash text: pane ids contain ':').
type route struct {
	method, path string
	pattern      *regexp.Regexp
	serve        func(s *server, w http.ResponseWriter, r *http.Request, m []string)
}

// routes is the API, in the order a request is matched against it; none matching is a 404.
var routes = []route{
	{"GET", "/api/state", nil, (*server).stateRoute},
	{"POST", "", regexp.MustCompile(`^/api/orchestrators/([^/]+)/schedules/([^/]+)/run$`), (*server).runScheduleRoute},
	{"DELETE", "", todoPath, (*server).todoRoute},
	{"PATCH", "", todoPath, (*server).todoRoute},
	{"GET", "", regexp.MustCompile(`^/api/orchestrators/([^/]+)/activity$`), (*server).activityRoute},
	{"GET", "", regexp.MustCompile(`^/api/orchestrators/([^/]+)/topics$`), (*server).topicsRoute},
	{"GET", "", regexp.MustCompile(`^/api/orchestrators/([^/]+)/topics/([^/]+)$`), (*server).topicsRoute},
	{"GET", "", regexp.MustCompile(`^/api/orchestrators/([^/]+)/pages$`), (*server).pagesRoute},
	{"DELETE", "", regexp.MustCompile(`^/api/orchestrators/([^/]+)/pages/([0-9a-f]{32})$`), (*server).pageDeleteRoute},
	{"POST", "", regexp.MustCompile(`^/api/orchestrators/([^/]+)/activity/seen$`), (*server).activityRoute},
	{"GET", "/api/config", nil, (*server).configRoute},
	{"PATCH", "/api/config", nil, (*server).configPatch},
	{"POST", "/api/bridge/restart", nil, (*server).restartRoute},
	{"GET", "", rulesPath, (*server).rulesRoute},
	{"PUT", "", rulesPath, (*server).rulesRoute},
	{"POST", "", regexp.MustCompile(`^/api/orchestrators/([^/]+)/(start|send|answer|interrupt|clear|stop|model|compact|reload|undelivered)$`), (*server).headlessRoute},
	{"POST", "/api/crit", nil, (*server).critRoute},
	{"DELETE", "", regexp.MustCompile(`^/api/crit/([0-9a-f]{16})$`), (*server).critDeleteRoute},
	{"POST", "/api/agents", nil, (*server).startAgentRoute},
	{"DELETE", "", regexp.MustCompile(`^/api/panes/([^/]+)$`), (*server).stopPaneRoute},
	{"", "", regexp.MustCompile(`^/api/panes/([^/]+)/(\w+)$`), (*server).paneRoute},
	{"", "", regexp.MustCompile(`^/api/agents/([^/]+)/(\w+)$`), (*server).agentRoute},
}

var (
	todoPath  = regexp.MustCompile(`^/api/orchestrators/([^/]+)/todos/([^/]+)$`)
	rulesPath = regexp.MustCompile(`^/api/orchestrators/([^/]+)/rules$`)
)

func (s *server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	// the path as sent, still percent-encoded (WHATWG URL's pathname): pane ids are
	// matched as one segment, then decoded
	pathname := r.URL.EscapedPath()
	httpapi.Secure(w.Header()) // every answer, before anything answers (a review's and a page's set their own CSP over it)
	if httpapi.IsUpgrade(r) {
		s.serveUpgrade(w, r, pathname)
		return
	}
	_ = http.NewResponseController(w).SetReadDeadline(time.Now().Add(requestTimeout))

	if pathname == "/healthz" { // no auth
		httpapi.JSONOK(w, struct {
			OK             bool `json:"ok"`
			HerdrConnected bool `json:"herdrConnected"`
		}{true, s.client.IsConnected()})
		return
	}
	if strings.HasPrefix(pathname, "/crit/") { // a review's page: its cookie, not the token (internal/review)
		s.crits.Serve(w, r, pathname)
		return
	}
	if strings.HasPrefix(pathname, "/page/") { // a worker's page: its cookie, not the token
		s.pageRoute(w, r, pathname)
		return
	}
	if !strings.HasPrefix(pathname, "/api") && !strings.HasPrefix(pathname, "/ws") { // no auth
		httpapi.ServeStatic(s.web, w, r, pathname)
		return
	}
	if strings.HasPrefix(pathname, "/api") && !httpapi.VerifyToken(httpapi.ExtractToken(r)) {
		httpapi.JSONError(w, http.StatusUnauthorized, "unauthorized", "missing or invalid token")
		return
	}
	for _, rt := range routes {
		if rt.method != "" && rt.method != r.Method {
			continue
		}
		var m []string
		if rt.pattern != nil {
			m = rt.pattern.FindStringSubmatch(pathname)
		}
		if m != nil || rt.pattern == nil && rt.path == pathname {
			rt.serve(s, w, r, m)
			return
		}
	}
	httpapi.JSONError(w, http.StatusNotFound, "not_found", "not found")
}

func (s *server) stateRoute(w http.ResponseWriter, r *http.Request, _ []string) {
	httpapi.SetPageCookie(w, r) // the app asks for the State as it opens
	st := s.state()
	if st == nil {
		httpapi.JSONError(w, http.StatusBadGateway, "unavailable", "herdr not connected")
		return
	}
	httpapi.JSONOK(w, s.clientState(st))
}

// deskNamed is the configured Desk seg (still percent-encoded) names: false for none, or a malformed seg.
func (s *server) deskNamed(seg string) (desk.OrchestratorDef, bool) {
	name, ok := httpapi.DecodePathSegment(seg)
	i := slices.IndexFunc(s.cfg.Orchestrators, func(d desk.OrchestratorDef) bool { return ok && d.Name == name })
	if i < 0 {
		return desk.OrchestratorDef{}, false
	}
	return s.cfg.Orchestrators[i], true
}

// noHeadlessPane answers 404 for a headless orchestrator's id (hl:<name>): it has no herdr
// pane, only a transcript; true when it answered.
func noHeadlessPane(w http.ResponseWriter, id string) bool {
	if !strings.HasPrefix(id, "hl:") {
		return false
	}
	httpapi.JSONError(w, http.StatusNotFound, "not_found", id+" is a headless orchestrator: use /api/orchestrators/<name>/…")
	return true
}
