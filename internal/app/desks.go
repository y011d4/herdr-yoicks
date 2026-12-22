package app

// The server's side of the Desks' files and the configuration (internal/desk): GET and PATCH /api/config, a restart
// asked for from the app, a Desk's rules, and the minute's looks.

import (
	"bytes"
	"encoding/json"
	"errors"
	"io/fs"
	"net/http"
	"os"
	"slices"
	"strings"

	"github.com/y011d4/herdr-yoicks/internal/desk"
	"github.com/y011d4/herdr-yoicks/internal/fsx"
	"github.com/y011d4/herdr-yoicks/internal/httpapi"
	"github.com/y011d4/herdr-yoicks/internal/model"
)

// stopGoneDesks stops the child of a Desk whose dir was deleted by hand (each minute): deleting it takes the Desk out,
// and its child would run on with none of its files until the restart.
func (s *server) stopGoneDesks() {
	for _, h := range s.headless {
		if _, running := h.view(); !running || h.def.Desk == "" {
			continue
		}
		if _, err := os.Lstat(h.def.Desk); errors.Is(err, fs.ErrNotExist) {
			logf("[desks] %s: its directory %s is gone: its orchestrator stops", h.def.Name, h.def.Desk)
			s.bg.Go(func() { h.Stop() })
		}
	}
}

// stale notes the keys the running bridge hasn't taken up of a config.json as read (none while the
// file can't be read: there is nothing to take up).
func (s *server) stale(file map[string]any, readable bool) []string {
	keys := []string{}
	if readable {
		keys = desk.RestartKeys(s.cfg, desk.ConfigFrom(file))
	}
	s.configStale.Store(&keys)
	return keys
}

// checkConfig looks at config.json again (each minute).
func (s *server) checkConfig() []string {
	file, _, _, readable := desk.DiskConfig(s.cfg.File, s.cfg.DataDir)
	return s.stale(file, readable)
}

// configRoute is GET /api/config: config.json and the Desks' files, for the app's Settings.
func (s *server) configRoute(w http.ResponseWriter, _ *http.Request, _ []string) {
	file, rev, problem, readable := desk.DiskConfig(s.cfg.File, s.cfg.DataDir)
	httpapi.JSONOK(w, desk.View(s.cfg, file, rev, problem, s.stale(file, readable)))
	s.broadcastState() // the look it took may have found keys to take up
}

// restartRoute is POST /api/bridge/restart: the bridge ends as on a SIGTERM (its orchestrators
// stopped, to be resumed) and runs itself again, taking up config.json. Refused where the app
// couldn't follow it or it couldn't come back: a file that doesn't parse (the bridge would start
// on its defaults), a host or port that changed (the phone's way in goes through the old one), a
// binary that is gone.
func (s *server) restartRoute(w http.ResponseWriter, _ *http.Request, _ []string) {
	file, _, problem, readable := desk.DiskConfig(s.cfg.File, s.cfg.DataDir)
	disk := desk.ConfigFrom(file)
	switch {
	case s.restart == nil:
		httpapi.JSONError(w, http.StatusNotImplemented, "error", "this bridge can't restart itself")
	case !readable:
		httpapi.JSONError(w, http.StatusConflict, "config_unreadable", problem)
	case disk.Host != s.cfg.Host || disk.Port != s.cfg.Port:
		httpapi.JSONError(w, http.StatusConflict, "listen_changed", "config.json changes the host or port: restart the bridge at the PC")
	case !isExecutable(selfExe):
		httpapi.JSONError(w, http.StatusConflict, "no_binary", "the bridge's binary isn't at "+selfExe+" any more: restart it at the PC")
	default:
		logf("[config] restart asked from the web UI")
		httpapi.JSONOK(w, httpapi.OKWith(struct{}{}))
		s.restart()
	}
}

func isExecutable(path string) bool {
	info, err := os.Stat(path)
	return err == nil && info.Mode().IsRegular() && info.Mode().Perm()&0o111 != 0
}

// configSaved is PATCH /api/config's answer.
type configSaved struct {
	Rev           string   `json:"rev"`
	RestartNeeded []string `json:"restartNeeded"`
}

// configBodyLimit is PATCH /api/config's: past httpapi.BodyLimit, as a Desk's schedules alone, all of them each time, can be
// (10 of a 1000-character instruction, 4 bytes a character, and an 8000-byte command whose quotes JSON escapes: ~205 KB,
// as the app's JSON.stringify writes them).
const configBodyLimit = 256 * 1024

// configPatch is PATCH /api/config {baseRev, canary?, publicUrl?, orchestrators?, launchProfiles?, schedules?}.
func (s *server) configPatch(w http.ResponseWriter, r *http.Request, _ []string) {
	data := httpapi.ReadBodyBytes(w, r, configBodyLimit)
	if data == nil {
		return
	}
	var body struct {
		BaseRev *string `json:"baseRev"`
		desk.ConfigEdit
	}
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.DisallowUnknownFields() // a key the form doesn't have (host, port, notify_url…) is no edit
	if err := dec.Decode(&body); err != nil || body.BaseRev == nil {
		httpapi.JSONError(w, http.StatusBadRequest, "invalid_params", "baseRev, and canary, publicUrl, orchestrators, launchProfiles or schedules (no other key can be set from the app)")
		return
	}
	edit := body.ConfigEdit
	what, rev, stale, err := s.saveConfig(edit, *body.BaseRev, "the web UI", "yoicks: settings changed from the app")
	if err != nil {
		httpapi.SendError(w, err)
		return
	}
	if what == "" { // a Save with nothing changed: nothing to log or tell
		httpapi.JSONOK(w, httpapi.OKWith(configSaved{Rev: rev, RestartNeeded: stale}))
		return
	}
	_, saved, _, _ := desk.DiskConfig(s.cfg.File, s.cfg.DataDir) // the files as written
	httpapi.JSONOK(w, httpapi.OKWith(configSaved{Rev: saved, RestartNeeded: stale}))
}

// saveConfig is desk.Save of edit over baseRev and what follows it, for the app's PATCH /api/config and a Desk's own
// schedule tool alike: logged by its keys (by: who saved it), told on the PC (title: the notification's), the State's
// configStale (stale) and the schedules looked at again, the State pushed. what "": nothing changed, so nothing logged or
// told (rev: the files' as read).
func (s *server) saveConfig(edit desk.ConfigEdit, baseRev, by, title string) (what, rev string, stale []string, err error) {
	what, rev, err = desk.Save(s.cfg, edit, baseRev, func(name string) (known, running bool) {
		if h := s.headless[name]; h != nil {
			_, running = h.view()
			return true, running
		}
		return false, false
	})
	if err != nil {
		return "", "", nil, err
	}
	if edit.Orchestrators != nil {
		s.applyDesks() // in effect as the save answers (the file as it is, a hand edit's too)
	}
	if what == "" {
		stale = s.checkConfig()
		s.broadcastState() // the look may have found keys to take up (a hand edit), as GET /api/config's
		return "", rev, stale, nil
	}
	logf("[config] saved from %s: %s", by, what) // the keys, the env variables' and the profiles' names, never a value
	stale = s.checkConfig()
	// said at the PC too: a change to what the bridge does, made from a phone or by a Desk (never for an e2e preview's Desks)
	if slices.ContainsFunc(s.cfg.Orchestrators, func(d desk.OrchestratorDef) bool { return !strings.HasPrefix(d.Name, "wc-") }) {
		body := what
		if len(stale) > 0 {
			body += " (takes effect when the bridge restarts)"
		}
		// where the next connect QR sends the token: the address itself, so a change nobody at the PC made is seen
		if edit.PublicURL != nil {
			if u := strings.TrimRight(model.JSTrim(*edit.PublicURL), "/"); u == "" {
				body += ". The connect QR no longer has a public URL"
			} else {
				body += ". The connect QR now points at " + u
			}
		}
		s.bg.Go(func() {
			s.rpc("notification.show", map[string]any{"title": title, "body": body, "sound": "none"})
		})
	}
	if edit.Schedules != nil { // a new check's baseline at once, and the State's next times
		s.lookSoon()
	}
	s.broadcastState()
	return what, "", stale, nil
}

// rulesSaved is PUT's answer; rulesConflict its 409 (the error envelope, plus what is there now).
type rulesSaved struct {
	Rev string `json:"rev"`
}

type rulesConflict struct {
	httpapi.ErrorBody
	Local string `json:"local"`
	Rev   string `json:"rev"`
}

// rulesRoute is GET /api/orchestrators/:name/rules (its local.md and the bundled rules) and PUT {text, baseRev}
// (local.md saved, while it still has baseRev: else 409 with what is there now).
func (s *server) rulesRoute(w http.ResponseWriter, r *http.Request, m []string) {
	def, ok := s.deskNamed(m[1])
	if !ok {
		httpapi.JSONError(w, http.StatusNotFound, "not_found", "no such orchestrator")
		return
	}
	if r.Method == "GET" {
		v, err := desk.Rules(def, s.rules)
		if err != nil {
			httpapi.JSONError(w, http.StatusInternalServerError, "error", "could not read local.md: "+err.Error())
			return
		}
		httpapi.JSONOK(w, v)
		return
	}
	body := httpapi.ReadBodyMax(w, r, 6*desk.MaxRules+1024) // JSON escapes a byte into six at most
	if body == nil {
		return
	}
	text, ok := body["text"].(string)
	baseRev, revOK := body["baseRev"].(string)
	if !ok || !revOK {
		httpapi.JSONError(w, http.StatusBadRequest, "invalid_params", "text and baseRev must be strings")
		return
	}
	rev, current, err := desk.SaveRules(def, text, baseRev)
	var le *model.LifecycleError
	if errors.As(err, &le) && le.Code == "conflict" {
		var c rulesConflict
		c.Error.Code, c.Error.Message = le.Code, le.Message
		c.Local, c.Rev = string(current), fsx.Rev(current)
		if current == nil { // it is gone
			c.Rev = ""
		}
		httpapi.WriteJSON(w, http.StatusConflict, c)
		return
	} else if err != nil {
		httpapi.SendError(w, err)
		return
	}
	if h := s.headless[def.Name]; h != nil {
		h.noteRules()
	}
	s.broadcastState() // its Desk shows the rules its child hasn't read yet
	httpapi.JSONOK(w, httpapi.OKWith(rulesSaved{Rev: rev}))
}
