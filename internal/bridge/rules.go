package bridge

// An orchestrator's rules, for its Desk's Rules sheet: its own (local.md, the user's file, which
// the sheet edits) and the bundled ones (read only). The file is named by its orchestrator, one of
// the configured ones: no request ever carries a path.

import (
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/y011d4/herdr-yoicks/internal/fsx"
)

// maxLocalRules is how long a local.md the sheet saves may be (bytes): far over what a set of
// rules needs, and what the orchestrator carries in every turn's context.
const maxLocalRules = 64 * 1024

var rulesRoute = regexp.MustCompile(`^/api/orchestrators/([^/]+)/rules$`)

// RulesView is GET /api/orchestrators/:name/rules.
type RulesView struct {
	// local.md's text, and what a save names as the text it edits ("" = no file yet)
	Local string `json:"local"`
	Rev   string `json:"rev"`
	// false: local.md isn't a regular file (a symlink, say): neither read (local is "") nor saved
	Editable bool `json:"editable"`
	// the bundled rules as this orchestrator gets them (rules.md: rewritten at each start)
	Builtin string `json:"builtin"`
}

// rulesSaved is PUT's answer; rulesConflict its 409 (the error envelope, plus what is there now).
type rulesSaved struct {
	Rev string `json:"rev"`
}

type rulesConflict struct {
	errorBody
	Local string `json:"local"`
	Rev   string `json:"rev"`
}

func localRulesPath(def OrchestratorDef) string { return filepath.Join(def.Dir, "local.md") }

// localRulesRev is local.md's rev now ("" = no file, or one that can't be read).
func localRulesRev(def OrchestratorDef) string {
	_, rev, err := fsx.ReadText(localRulesPath(def))
	if err != nil && !errors.Is(err, fsx.ErrNotRegular) {
		return ""
	}
	return rev
}

// localRulesText is text as a local.md holds it: LF line ends, a newline at the end. An error says
// what the sheet can't save.
func localRulesText(text string) (string, error) {
	if !utf8.ValidString(text) || strings.ContainsRune(text, 0) {
		return "", errors.New("text must be UTF-8 text")
	}
	text = strings.ReplaceAll(text, "\r\n", "\n")
	if text != "" && !strings.HasSuffix(text, "\n") {
		text += "\n"
	}
	if len(text) > maxLocalRules { // as stored: what GET gives back, PUT takes
		return "", errors.New("text is over 64 KB")
	}
	return text, nil
}

// rulesRouteHandler serves GET (the rules) and PUT {text, baseRev} (local.md saved, while it still
// has baseRev: else 409 with what is there now).
func (s *server) rulesRouteHandler(w http.ResponseWriter, r *http.Request, def OrchestratorDef) {
	path := localRulesPath(def)
	if r.Method == "GET" {
		content, rev, err := fsx.ReadText(path)
		if err != nil && !errors.Is(err, fsx.ErrNotRegular) {
			jsonError(w, http.StatusInternalServerError, "error", "could not read local.md: "+err.Error())
			return
		}
		jsonOK(w, RulesView{Local: string(content), Rev: rev, Editable: err == nil, Builtin: s.rules})
		return
	}
	body := readBodyMax(w, r, 6*maxLocalRules+1024) // JSON escapes a byte into six at most
	if body == nil {
		return
	}
	raw, ok := body["text"].(string)
	baseRev, revOK := body["baseRev"].(string)
	if !ok || !revOK {
		jsonError(w, http.StatusBadRequest, "invalid_params", "text and baseRev must be strings")
		return
	}
	text, err := localRulesText(raw)
	if err != nil {
		jsonError(w, http.StatusBadRequest, "invalid_params", err.Error())
		return
	}
	if _, err := os.Stat(def.Desk); err != nil { // taken out, its dir moved to removed/ (removeDesk), or deleted
		jsonError(w, http.StatusConflict, "gone", "its directory "+def.Desk+" is gone: restart the bridge")
		return
	}
	if err := fsx.MkdirIn(def.Dir, 0o777); err != nil { // as ensureOrchestratorDir makes it
		jsonError(w, http.StatusInternalServerError, "error", err.Error())
		return
	}
	current, err := fsx.SaveText(path, filepath.Join(def.Desk, "backups", "local.md"), baseRev, []byte(text), time.Now())
	switch {
	case errors.Is(err, fsx.ErrChanged):
		var c rulesConflict
		c.Error.Code, c.Error.Message = "conflict", "local.md changed on disk since it was read"
		c.Local, c.Rev = string(current), fsx.Rev(current)
		if current == nil { // it is gone
			c.Rev = ""
		}
		writeJSON(w, http.StatusConflict, c)
		return
	case errors.Is(err, fsx.ErrNotRegular):
		jsonError(w, http.StatusConflict, "not_editable", "local.md isn't a regular file (a symlink?): edit it where it lives")
		return
	case err != nil:
		jsonError(w, http.StatusInternalServerError, "error", "could not save local.md: "+err.Error())
		return
	}
	// never the text: workers read the log
	logf("[rules] %s: local.md saved from the web UI (%d bytes)", def.Name, len(text))
	if h := s.headless[def.Name]; h != nil {
		h.noteRules()
	}
	s.broadcastState() // its Desk shows the rules its child hasn't read yet
	jsonOK(w, okWith(rulesSaved{Rev: fsx.Rev([]byte(text))}))
}
