package model

// The State from a herdr snapshot and its events. Nothing here modifies its input: ApplyEvent and ApplyCompletionSeqs
// return new states that share the unchanged nodes (copy-on-write).

import (
	"slices"
	"strings"
	"time"
)

// PaneSetChangingEvents change the workspace/tab/pane structure: the client
// re-fetches the snapshot and re-subscribes (per-pane status subscriptions must
// track the pane set). Every subscribed lifecycle event is either here or in
// AppliedEvents (the routing test checks it).
var PaneSetChangingEvents = map[string]bool{
	"pane_created": true, "pane_closed": true, "pane_moved": true, "pane_exited": true,
	// an agent appeared in / left an existing pane: status events carry no cwd, and a
	// shell may have cd-ed before launching, so re-snapshot (cwd, launchCwd, presence)
	"pane_agent_detected": true,
	"workspace_created":   true, "workspace_updated": true, "workspace_moved": true, "workspace_closed": true,
	"tab_created": true, "tab_closed": true, "tab_moved": true,
	"worktree_created": true, "worktree_opened": true, "worktree_removed": true,
}

// AppliedEvents are applied in place by ApplyEvent (no re-snapshot).
var AppliedEvents = map[string]bool{
	"pane_agent_status_changed": true,
	"workspace_focused":         true, "tab_focused": true, "pane_focused": true,
	"workspace_renamed": true, "tab_renamed": true,
}

func NowMs() int64 { return time.Now().UnixMilli() }

// StatusOf is an agent's status, "unknown" for none.
func StatusOf(a *AgentInfo) string {
	if a == nil || a.Status == "" {
		return "unknown"
	}
	return a.Status
}

func normalizeAgent(p RawPane, now int64) *AgentInfo {
	if p.Agent == "" {
		return nil
	}
	return &AgentInfo{
		Name:        Strp(p.Agent),
		DisplayName: Strp(FirstNonEmpty(p.DisplayAgent, p.Agent)),
		Status:      FirstNonEmpty(p.AgentStatus, "unknown"),
		SinceUnixMs: now,
		// no completionSeq and stateChangeSeq: snapshots don't have them (ApplyCompletionSeqs)
		Session: claudeSession(p.AgentSession),
	}
}

// claudeSession is a Claude Code agent_session's id ("" for none or another agent's).
func claudeSession(s *RawAgentSession) string {
	if s == nil || !strings.HasPrefix(s.Source, "herdr:claude") {
		return ""
	}
	return s.Value
}

func normalizeWorktree(ws RawWorkspace) *WorktreeInfo {
	wt := ws.Worktree
	// a workspace has worktree context only when herdr resolved a repo for it;
	// repo_key is the grouping identity, so its absence means none
	if wt == nil || wt.RepoKey == "" {
		return nil
	}
	return &WorktreeInfo{
		RepoKey:          wt.RepoKey,
		RepoName:         wt.RepoName,
		RepoRoot:         wt.RepoRoot,
		CheckoutPath:     wt.CheckoutPath,
		IsLinkedWorktree: wt.IsLinkedWorktree != nil && *wt.IsLinkedWorktree,
		// herdr has no branch; worktree-resolve fills it in from git
	}
}

func normalizePane(p RawPane, now int64) *PaneNode {
	return &PaneNode{
		PaneID:    p.PaneID,
		Focused:   p.Focused,
		Cwd:       Strp(FirstNonEmpty(p.ForegroundCwd, p.Cwd)),
		LaunchCwd: Strp(p.Cwd),
		Title:     Strp(p.Title),
		Agent:     normalizeAgent(p, now),
	}
}

// CreateState builds the State from a snapshot (result.snapshot of session.snapshot).
// An agent whose status is unchanged since prev keeps its sinceUnixMs and seqs, so
// re-snapshots (pane-set rebuilds) don't reset transition times.
func CreateState(snap RawSnapshot, now int64, prev *State) *State {
	s := &State{paneByID: map[string]*PaneNode{}, tabByID: map[string]*TabNode{}}
	for _, p := range snap.Panes {
		pane := normalizePane(p, now)
		if prev != nil {
			if pp := prev.paneByID[p.PaneID]; pane.Agent != nil && pp != nil && pp.Agent != nil {
				pane.Agent.HerdrName = pp.Agent.HerdrName // agent.list's, until it says otherwise
				if pp.Agent.Status == pane.Agent.Status {
					pane.Agent.SinceUnixMs = pp.Agent.SinceUnixMs
					pane.Agent.CompletionSeq = pp.Agent.CompletionSeq
					pane.Agent.StateChangeSeq = pp.Agent.StateChangeSeq
				}
			}
		}
		if _, dup := s.paneByID[p.PaneID]; !dup {
			s.paneOrder = append(s.paneOrder, p.PaneID)
		}
		s.paneByID[p.PaneID] = pane
	}
	for _, t := range snap.Tabs {
		s.tabByID[t.TabID] = &TabNode{TabID: t.TabID, Label: t.LabelOr(t.TabID), Panes: []*PaneNode{}}
	}
	for _, p := range snap.Panes {
		if tab := s.tabByID[p.TabID]; tab != nil {
			if pane := s.paneByID[p.PaneID]; pane != nil {
				tab.Panes = append(tab.Panes, pane)
			}
		}
	}
	s.Workspaces = []*WorkspaceNode{}
	for _, ws := range snap.Workspaces {
		tabs := []*TabNode{}
		for _, t := range snap.Tabs {
			if t.WorkspaceID == ws.WorkspaceID {
				if tab := s.tabByID[t.TabID]; tab != nil {
					tabs = append(tabs, tab)
				}
			}
		}
		// a representative cwd: the focused pane of the active tab, else its first
		var cwd *string
		if ws.ActiveTabID != "" {
			if active := s.tabByID[ws.ActiveTabID]; active != nil {
				var pick *PaneNode
				for _, p := range active.Panes {
					if p.Focused {
						pick = p
						break
					}
				}
				if pick == nil && len(active.Panes) > 0 {
					pick = active.Panes[0]
				}
				if pick != nil && pick.Cwd != nil {
					cwd = pick.Cwd
				}
			}
		}
		s.Workspaces = append(s.Workspaces, &WorkspaceNode{
			WorkspaceID: ws.WorkspaceID,
			Label:       FirstNonEmpty(ws.Label, ws.WorkspaceID),
			Cwd:         cwd,
			Worktree:    normalizeWorktree(ws),
			Tabs:        tabs,
		})
	}
	s.Connected = true
	s.Herdr = HerdrInfo{Version: Strp(snap.Version)}
	if snap.Protocol != 0 {
		v := snap.Protocol
		s.Herdr.Protocol = &v
	}
	s.Focused = Focus{
		WorkspaceID: Strp(snap.FocusedWorkspaceID),
		TabID:       Strp(snap.FocusedTabID),
		PaneID:      Strp(snap.FocusedPaneID),
	}
	return s
}

func Str(data map[string]any, key string) (string, bool) {
	v, ok := data[key].(string)
	return v, ok
}

// ApplyEvent applies a herdr event (dot or underscore name) and returns the new
// state and any agent status changes. s is not modified.
func ApplyEvent(s *State, name string, data map[string]any, now int64) (*State, []StatusChange) {
	var changes []StatusChange
	paneByID := make(map[string]*PaneNode, len(s.paneByID))
	for k, v := range s.paneByID {
		paneByID[k] = v
	}
	// tabs are copied (with their pane slices) because their panes may be replaced
	tabByID := make(map[string]*TabNode, len(s.tabByID))
	for k, t := range s.tabByID {
		c := *t
		c.Panes = append(make([]*PaneNode, 0, len(t.Panes)), t.Panes...) // [] stays [] in the json
		tabByID[k] = &c
	}
	focused := s.Focused
	workspaces := s.Workspaces

	replacePaneInTab := func(updated *PaneNode) {
		for _, tab := range tabByID {
			for i, p := range tab.Panes {
				if p.PaneID == updated.PaneID {
					tab.Panes[i] = updated
					return
				}
			}
		}
	}

	switch strings.ReplaceAll(name, ".", "_") {
	case "pane_agent_status_changed":
		paneID, _ := Str(data, "pane_id")
		pane := paneByID[paneID]
		if pane == nil {
			break
		}
		from := StatusOf(pane.Agent)
		to, _ := Str(data, "agent_status")
		if to == "" {
			to = "unknown"
		}
		if from == to {
			break
		}
		// optional fields in the event fill in agents that started after the snapshot
		agent := &AgentInfo{Status: "unknown", SinceUnixMs: now}
		if pane.Agent != nil {
			c := *pane.Agent
			agent = &c
		}
		agent.Status, agent.SinceUnixMs = to, now
		agent.CompletionSeq, agent.StateChangeSeq = nil, nil // a new status; agent.list fills them in
		if v, ok := Str(data, "agent"); ok {
			agent.Name = &v
		}
		if da, ok := Str(data, "display_agent"); ok {
			agent.DisplayName = &da
		} else if v, ok := Str(data, "agent"); ok {
			agent.DisplayName = &v
		}
		updated := *pane
		if v, ok := Str(data, "title"); ok {
			updated.Title = &v
		}
		updated.Agent = agent
		paneByID[paneID] = &updated
		replacePaneInTab(&updated)
		changes = append(changes, StatusChange{PaneID: paneID, From: from, To: to, Agent: agent})

	case "workspace_focused":
		if v, _ := Str(data, "workspace_id"); v != "" {
			focused.WorkspaceID = &v
		}

	case "tab_focused":
		if v, _ := Str(data, "tab_id"); v != "" {
			focused.TabID = &v
		}

	case "pane_focused":
		newID, _ := Str(data, "pane_id")
		for id, p := range paneByID {
			if should := id == newID; p.Focused != should {
				u := *p
				u.Focused = should
				paneByID[id] = &u
				replacePaneInTab(&u)
			}
		}
		focused.PaneID = Strp(newID)

	case "workspace_renamed":
		wsID, _ := Str(data, "workspace_id")
		label, _ := Str(data, "label")
		next := make([]*WorkspaceNode, len(workspaces))
		for i, ws := range workspaces {
			next[i] = ws
			if ws.WorkspaceID == wsID && label != "" {
				c := *ws
				c.Label = label
				next[i] = &c
			}
		}
		workspaces = next

	case "tab_renamed":
		tabID, _ := Str(data, "tab_id")
		if tab := tabByID[tabID]; tab != nil {
			if label, _ := Str(data, "label"); label != "" {
				tab.Label = label // tab is already this event's own copy
			}
		}
	}

	return &State{
		Connected: s.Connected, Herdr: s.Herdr, Focused: focused,
		Workspaces: rebuildWorkspaces(workspaces, tabByID),
		paneByID:   paneByID, paneOrder: s.paneOrder, tabByID: tabByID,
	}, changes
}

// rebuildWorkspaces points each workspace at the current version of its tabs.
func rebuildWorkspaces(workspaces []*WorkspaceNode, tabByID map[string]*TabNode) []*WorkspaceNode {
	out := make([]*WorkspaceNode, len(workspaces))
	for i, ws := range workspaces {
		c := *ws
		c.Tabs = make([]*TabNode, len(ws.Tabs))
		for j, t := range ws.Tabs {
			if cur := tabByID[t.TabID]; cur != nil {
				c.Tabs[j] = cur
			} else {
				c.Tabs[j] = t
			}
		}
		out[i] = &c
	}
	return out
}

// ApplyCompletionSeqs fills in each agent's completionSeq and stateChangeSeq, and its herdr
// name, from herdr's agent.list (the only place herdr reports them). The seqs only where the
// pane's status matches the reply and hasn't changed since the request went out
// (requestedAt): after done -> working -> done mid-request the reply would carry
// the previous completion's seq. The name and the Claude session (a /clear starts a
// new one) whatever the status. Returns s itself when nothing changed.
func ApplyCompletionSeqs(s *State, agents []RawAgentSeqs, requestedAt int64) *State {
	paneByID := make(map[string]*PaneNode, len(s.paneByID))
	for k, v := range s.paneByID {
		paneByID[k] = v
	}
	changed := false
	for _, a := range agents {
		pane := paneByID[a.PaneID]
		if pane == nil || pane.Agent == nil {
			continue
		}
		ag := pane.Agent
		seqs := ag.Status == a.AgentStatus && ag.SinceUnixMs < requestedAt &&
			!(eqSeq(ag.CompletionSeq, a.CompletionSeq) && eqSeq(ag.StateChangeSeq, a.StateChangeSeq))
		name := a.Name != "" && (ag.HerdrName == nil || *ag.HerdrName != a.Name)
		session := a.AgentSession != nil && claudeSession(a.AgentSession) != ag.Session
		if !seqs && !name && !session {
			continue
		}
		u := *pane
		na := *ag
		if seqs {
			na.CompletionSeq, na.StateChangeSeq = copySeq(a.CompletionSeq), copySeq(a.StateChangeSeq) // not the reply's own pointers
		}
		if name {
			na.HerdrName = Strp(a.Name)
		}
		if session {
			na.Session = claudeSession(a.AgentSession)
		}
		u.Agent = &na
		paneByID[a.PaneID] = &u
		changed = true
	}
	if !changed {
		return s
	}
	tabByID := make(map[string]*TabNode, len(s.tabByID))
	for k, t := range s.tabByID {
		c := *t
		c.Panes = make([]*PaneNode, len(t.Panes))
		for i, p := range t.Panes {
			if cur := paneByID[p.PaneID]; cur != nil {
				c.Panes[i] = cur
			} else {
				c.Panes[i] = p
			}
		}
		tabByID[k] = &c
	}
	return &State{
		Connected: s.Connected, Herdr: s.Herdr, Focused: s.Focused,
		Workspaces: rebuildWorkspaces(s.Workspaces, tabByID),
		paneByID:   paneByID, paneOrder: s.paneOrder, tabByID: tabByID,
	}
}

func copySeq(p *int64) *int64 {
	if p == nil {
		return nil
	}
	v := *p
	return &v
}

func eqSeq(a, b *int64) bool {
	if a == nil || b == nil {
		return a == b
	}
	return *a == *b
}

// Only is s with the panes ids names alone, in their tabs and workspaces (those left with none dropped) and no focus: a
// Desk-scoped token's (internal/app's desktoken.go). Only for its JSON: its lookups (Pane, Panes) find nothing.
func (s *State) Only(ids []string) *State {
	out := &State{Connected: s.Connected, Herdr: s.Herdr, Workspaces: []*WorkspaceNode{}}
	for _, ws := range s.Workspaces {
		var tabs []*TabNode
		for _, tab := range ws.Tabs {
			var panes []*PaneNode
			for _, p := range tab.Panes {
				if slices.Contains(ids, p.PaneID) {
					panes = append(panes, p)
				}
			}
			if len(panes) > 0 {
				t := *tab
				t.Panes = panes
				tabs = append(tabs, &t)
			}
		}
		if len(tabs) > 0 {
			w := *ws
			w.Tabs = tabs
			out.Workspaces = append(out.Workspaces, &w)
		}
	}
	return out
}

// AgentsOfAccount lists the agent panes of account (never null), in pane order.
func AgentsOfAccount(s *State, accounts map[string]*string, account string) []string {
	agents := []string{}
	for _, id := range s.paneOrder {
		if a := accounts[id]; s.paneByID[id].Agent != nil && a != nil && *a == account {
			agents = append(agents, id)
		}
	}
	return agents
}
