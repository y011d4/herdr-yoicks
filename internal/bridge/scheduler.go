package bridge

// The server's side of the Desks' schedules (internal/schedule): their files read, the minute's look, and Run now.

import (
	"net/http"
	"time"

	"github.com/y011d4/herdr-yoicks/internal/schedule"
)

// fileSchedules is each Desk's schedules in a config.json, by name (an entry as parseOrchestrators picks it: the first
// of each usable name).
func fileSchedules(file map[string]any) map[string][]schedule.Config {
	out := map[string][]schedule.Config{}
	entries, _ := file["orchestrators"].([]any)
	for _, e := range entries {
		entry, _ := e.(map[string]any)
		name, ok := nonEmpty(entry["name"])
		if _, seen := out[name]; !ok || !orchestratorNameRE.MatchString(name) || seen {
			continue
		}
		if _, broken := entry["env"].(deskProblem); broken { // its Desk's files can't be read: none runs, its records kept
			continue
		}
		list, _ := entry["schedules"].([]any)
		out[name] = schedule.Parse(list)
	}
	return out
}

// lookSchedules is the minute's look at the Desks' schedules, config.json as it is now (one that doesn't parse runs
// none, and keeps their records: Settings says why), then a push of the State.
func (s *server) lookSchedules(now time.Time) {
	file, _, _, readable := diskConfig(s.cfg.File, s.cfg.DataDir)
	if !readable {
		s.sched.Look(now, nil)
		return
	}
	s.sched.Look(now, fileSchedules(file))
	s.broadcastState()
}

// lookSoon is a look now, on its own goroutine (after a save from the app: a new schedule's baseline is taken at once,
// and the State shows its next time; and each minute).
func (s *server) lookSoon() {
	s.bg.Go(func() { s.lookSchedules(s.sched.Now()) })
}

// runScheduleRoute is POST /api/orchestrators/:name/schedules/:id/run, the app's Run now: the schedule as config.json
// has it now, at once, while its Desk runs. It answers once the run is done: {result}.
func (s *server) runScheduleRoute(w http.ResponseWriter, name, id string) {
	if s.headless[name] == nil {
		jsonError(w, http.StatusNotFound, "not_found", "no such orchestrator")
		return
	}
	file, _, problem, readable := diskConfig(s.cfg.File, s.cfg.DataDir)
	if !readable {
		jsonError(w, http.StatusConflict, "config_unreadable", problem)
		return
	}
	result, err := s.sched.RunNow(name, id, fileSchedules(file))
	if err != nil {
		sendError(w, err)
		return
	}
	s.broadcastState()
	jsonOK(w, struct {
		OK     bool            `json:"ok"`
		Result *ScheduleResult `json:"result"`
	}{true, result})
}
