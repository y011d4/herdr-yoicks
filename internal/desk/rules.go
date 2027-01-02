package desk

// An orchestrator's rules, for its Desk's Rules sheet: its own (local.md, the user's file, which the sheet edits) and the
// bundled ones (read only). The file is named by its orchestrator, one of the configured ones: no request ever carries a
// path.

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/y011d4/herdr-yoicks/internal/fsx"
	"github.com/y011d4/herdr-yoicks/internal/model"
)

// MaxRules is how long a local.md the sheet saves may be (bytes): far over what a set of rules needs, and what the
// orchestrator carries in every turn's context.
const MaxRules = 64 * 1024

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

func rulesPath(def OrchestratorDef) string { return filepath.Join(def.Dir, "local.md") }

// RulesRev is local.md's rev now ("" = no file, or one that can't be read).
func RulesRev(def OrchestratorDef) string {
	_, rev, err := fsx.ReadText(rulesPath(def))
	if err != nil && !errors.Is(err, fsx.ErrNotRegular) {
		return ""
	}
	return rev
}

// rulesText is text as a local.md holds it: LF line ends, a newline at the end. An error says what the sheet can't save.
func rulesText(text string) (string, error) {
	if !utf8.ValidString(text) || strings.ContainsRune(text, 0) {
		return "", errors.New("text must be UTF-8 text")
	}
	text = strings.ReplaceAll(text, "\r\n", "\n")
	if text != "" && !strings.HasSuffix(text, "\n") {
		text += "\n"
	}
	if len(text) > MaxRules { // as stored: what GET gives back, PUT takes
		return "", errors.New("text is over 64 KB")
	}
	return text, nil
}

// Rules is def's rules for its sheet (builtin: the bundled rules.md).
func Rules(def OrchestratorDef, builtin string) (RulesView, error) {
	content, rev, err := fsx.ReadText(rulesPath(def))
	if err != nil && !errors.Is(err, fsx.ErrNotRegular) {
		return RulesView{}, err
	}
	return RulesView{Local: string(content), Rev: rev, Editable: err == nil, Builtin: def.bundled(builtin)}, nil
}

// SaveRules saves text as def's local.md while it still has baseRev: its rev, or why not (a *model.LifecycleError; a
// conflict's current is what is there now, nil once it is gone).
func SaveRules(def OrchestratorDef, text, baseRev string) (rev string, current []byte, err error) {
	text, err = rulesText(text)
	if err != nil {
		return "", nil, &model.LifecycleError{Status: 400, Code: "invalid_params", Message: err.Error()}
	}
	if _, err := os.Stat(def.Desk); err != nil { // taken out, its dir moved to removed/ (remove), or deleted
		return "", nil, &model.LifecycleError{Status: 409, Code: "gone", Message: "its directory " + def.Desk + " is gone: restart the bridge"}
	}
	if err := fsx.MkdirIn(def.Dir); err != nil { // as EnsureDir makes it
		return "", nil, &model.LifecycleError{Status: 500, Code: "error", Message: err.Error()}
	}
	current, err = fsx.SaveText(rulesPath(def), filepath.Join(def.Desk, "backups", "local.md"), baseRev, []byte(text), time.Now())
	switch {
	case errors.Is(err, fsx.ErrChanged):
		return "", current, &model.LifecycleError{Status: 409, Code: "conflict", Message: "local.md changed on disk since it was read"}
	case errors.Is(err, fsx.ErrNotRegular):
		return "", nil, &model.LifecycleError{Status: 409, Code: "not_editable", Message: "local.md isn't a regular file (a symlink?): edit it where it lives"}
	case err != nil:
		return "", nil, &model.LifecycleError{Status: 500, Code: "error", Message: "could not save local.md: " + err.Error()}
	}
	Logf("[rules] %s: local.md saved from the web UI (%d bytes)", def.Name, len(text)) // never the text: workers read the log
	return fsx.Rev([]byte(text)), nil, nil
}
