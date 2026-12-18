package app

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"

	"github.com/y011d4/herdr-yoicks/internal/desk"
	"github.com/y011d4/herdr-yoicks/internal/model"
	"github.com/y011d4/herdr-yoicks/internal/notify"
)

// broadcastAlert sends a headless orchestrator's new warning (or its to-do reminder) to every client, to
// ntfy and to the PC, and logs that it went out and how many clients' queues took it (not its text): a
// phone gets one only over its connection or ntfy, so this is what tells a missed one.
func (s *server) broadcastAlert(def desk.OrchestratorDef, kind, message string) {
	queued := 0
	if msg, err := model.MarshalRaw(model.WsOrchestratorAlertMessage{Type: "orchestrator_alert", Name: def.Name, Kind: kind, Message: message}); err == nil {
		s.bmu.Lock()
		for c := range s.clients {
			if c.desk != "" && c.desk != def.Name { // a Desk-scoped token hears its own Desk's alone
				continue
			}
			if c.queueMsg(msg) {
				queued++
			}
		}
		s.bmu.Unlock()
	}
	logf("[alert] %s %s: queued for %d client(s)", def.Name, kind, queued)
	if s.cfg.NotifyURL != nil && *s.cfg.NotifyURL != "" {
		go notify.Post(*s.cfg.NotifyURL, "yoicks "+def.Name+": "+kind, message)
	}
	s.showOnPC(def, model.FirstNonEmpty(def.Label, def.Name)+": "+kind, message, "request")
}

// checkClaude reads the last claude check (scripts/claude-canary.sh's <state>/canary.json):
// it goes into the state and to the headless orchestrators, and a failed one not seen before
// alerts once, to every client (orchestrator_alert, no name), ntfy and the PC. Only with a
// headless entry: without one the check concerns nothing here.
func (s *server) checkClaude() {
	if len(s.headless) == 0 {
		return
	}
	var c *model.ClaudeCheck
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
	if msg, err := model.MarshalRaw(model.WsOrchestratorAlertMessage{Type: "orchestrator_alert", Kind: "canary", Message: message}); err == nil {
		s.bmu.Lock()
		for cl := range s.clients {
			if cl.desk == "" { // not a Desk's: no Desk-scoped token hears it
				cl.queueMsg(msg)
			}
		}
		s.bmu.Unlock()
	}
	if s.cfg.NotifyURL != nil && *s.cfg.NotifyURL != "" {
		go notify.Post(*s.cfg.NotifyURL, "yoicks: claude check failed", message)
	}
	s.bg.Go(func() {
		s.rpc("notification.show", map[string]any{"title": "yoicks: claude check failed", "body": message, "sound": "request"})
	})
}

// checkWorkerVersions puts on each Desk the workers of its account whose Claude Code, by their transcript's newest reply,
// isn't a supported version (the minute's tick; a worker with no reply yet is left out until it has one).
func (s *server) checkWorkerVersions() {
	st := s.state()
	if st == nil {
		return
	}
	accounts, versions := s.accounts.Accounts(), map[string]string{} // each pane read once, whatever Desks share its account
	for _, h := range s.headless {
		var workers [][2]string
		for _, id := range model.AgentsOfAccount(st, accounts, h.account()) {
			v, seen := versions[id]
			if !seen {
				_, v = s.claudeReply(st, id, accounts[id])
				versions[id] = v
			}
			if v != "" {
				name := "pane " + id
				if n := st.Pane(id).Agent.HerdrName; n != nil && *n != "" {
					name = *n
				}
				workers = append(workers, [2]string{name, v})
			}
		}
		h.setWorkerVersions(workerVersionWarning(workers))
	}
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
	line := "[yoicks] " + model.Clip(string(b), 400)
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
	label := model.FirstNonEmpty(def.Label, def.Name)
	change := model.StatusChange{PaneID: "hl:" + def.Name, From: from, To: to, Agent: &model.AgentInfo{Name: &def.Name, DisplayName: &label, Status: to}}
	if st := s.state(); st != nil {
		s.broadcastAgentStatus(change, st)
		go notify.AgentStatus(change, st, s.cfg.NotifyURL)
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
