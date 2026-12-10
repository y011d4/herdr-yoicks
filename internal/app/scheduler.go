package app

// The server's side of the Desks' schedules (internal/schedule): their files read, the minute's look, and Run now.

import (
	"net/http"
	"time"

	"github.com/y011d4/herdr-yoicks/internal/desk"
	"github.com/y011d4/herdr-yoicks/internal/httpapi"
	"github.com/y011d4/herdr-yoicks/internal/model"
)

// lookSchedules is the minute's look at the Desks' schedules, config.json as it is now (one that doesn't parse runs
// none, and keeps their records: Settings says why), and at their auto_compact, then a push of the State.
func (s *server) lookSchedules(now time.Time) {
	file, _, _, readable := desk.DiskConfig(s.cfg.File, s.cfg.DataDir)
	if !readable {
		s.sched.Look(now, nil)
		return
	}
	s.applyAutoCompact() // before the schedules' checks, which may take a while
	s.sched.Look(now, desk.Schedules(file))
	s.broadcastState()
}

// applyAutoCompact gives each Desk's runner its auto_compact as its files have it now (unreadable: as it was), read and
// given under one lock, so an older read never lands after a newer one (the minute's look, a save from the app).
func (s *server) applyAutoCompact() {
	s.autoMu.Lock()
	defer s.autoMu.Unlock()
	file, _, _, readable := desk.DiskConfig(s.cfg.File, s.cfg.DataDir)
	if !readable {
		return
	}
	for _, d := range desk.ConfigFrom(file).Orchestrators {
		if h := s.headless[d.Name]; h != nil {
			h.setAutoCompact(d.AutoCompact)
		}
	}
}

// lookSoon is a look now, on its own goroutine (after a save from the app: a new schedule's baseline is taken at once,
// and the State shows its next time; and each minute).
func (s *server) lookSoon() {
	s.bg.Go(func() { s.lookSchedules(s.sched.Now()) })
}

// runScheduleRoute is POST /api/orchestrators/:name/schedules/:id/run, the app's Run now: the schedule as config.json
// has it now, at once, while its Desk runs. It answers once the run is done: {result}.
func (s *server) runScheduleRoute(w http.ResponseWriter, _ *http.Request, m []string) {
	name, ok := httpapi.DecodePathSegment(m[1])
	id, idOK := httpapi.DecodePathSegment(m[2])
	if !ok || !idOK {
		httpapi.JSONError(w, http.StatusNotFound, "not_found", "no such schedule")
		return
	}
	if s.headless[name] == nil {
		httpapi.JSONError(w, http.StatusNotFound, "not_found", "no such orchestrator")
		return
	}
	file, _, problem, readable := desk.DiskConfig(s.cfg.File, s.cfg.DataDir)
	if !readable {
		httpapi.JSONError(w, http.StatusConflict, "config_unreadable", problem)
		return
	}
	result, err := s.sched.RunNow(name, id, desk.Schedules(file))
	if err != nil {
		httpapi.SendError(w, err)
		return
	}
	s.broadcastState()
	httpapi.JSONOK(w, struct {
		OK     bool                  `json:"ok"`
		Result *model.ScheduleResult `json:"result"`
	}{true, result})
}
