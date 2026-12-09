package worker

// What each worker is for: one short line in the user's language that its orchestrator gives at
// agent_start (or agent_prompt, re-tasking it), which the agent rows and the drawer show under
// the worker's name (state `purposes`, by pane id). Kept in
// <state>/agent-purposes.json, so a bridge restart keeps them; an entry goes once its pane has no
// agent (the agent exited, or the pane is gone).

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"sync"

	"github.com/y011d4/herdr-yoicks/internal/fsx"
	"github.com/y011d4/herdr-yoicks/internal/model"
)

const (
	purposeMax = 60 // characters
	// how long the State may lag behind the agent_start or agent_prompt that set a purpose (ms)
	purposeGrace = 60_000
)

type purposeEntry struct {
	Purpose string `json:"purpose"`
	At      int64  `json:"at"`             // when it was set (ms)
	Seen    bool   `json:"seen,omitempty"` // its pane has been seen with an agent since
}

// PurposeStore is each worker's purpose, by pane id.
type PurposeStore struct {
	path     string
	mu       sync.Mutex
	m        map[string]purposeEntry // by pane id
	OnChange func()                  // after each Set
}

// NewPurposeStore loads path; no file yet, unreadable or malformed = empty.
func NewPurposeStore(path string) *PurposeStore {
	s := &PurposeStore{path: path, m: map[string]purposeEntry{}, OnChange: func() {}}
	var m map[string]purposeEntry
	if b, err := os.ReadFile(path); err == nil && json.Unmarshal(b, &m) == nil && m != nil {
		s.m = m
	}
	return s
}

// CheckPurpose is p as one line ("": none); the error says what to fix.
func CheckPurpose(p string) (string, error) {
	p = model.OneLine(p)
	if n := len([]rune(p)); n > purposeMax {
		return "", fmt.Errorf("purpose: one short line, at most %d characters (%d)", purposeMax, n)
	}
	return p, nil
}

// Set makes purpose (CheckPurpose's) the agent in paneID's, as of now; "" removes it.
func (s *PurposeStore) Set(paneID, purpose string, now int64) {
	s.mu.Lock()
	if purpose == "" {
		delete(s.m, paneID)
	} else {
		s.m[paneID] = purposeEntry{Purpose: purpose, At: now}
	}
	s.persist()
	s.mu.Unlock()
	s.OnChange()
}

// Purposes is each agent's purpose, by pane id (a copy).
func (s *PurposeStore) Purposes() map[string]string {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make(map[string]string, len(s.m))
	for id, e := range s.m {
		out[id] = e.Purpose
	}
	return out
}

// Prune drops the purposes of agents gone, as st (a connected State) shows them: an entry whose
// pane has no agent, once that pane has been seen with one since the entry was set, or once
// purposeGrace has passed (the State can lag behind the call that set it; an agent gone within it
// is never seen).
// ponytail: an agent replaced in its pane while the bridge was down keeps the old purpose; compare
// herdr names if that shows up.
func (s *PurposeStore) Prune(st *model.State, now int64) {
	if !st.Connected {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	changed := false
	for id, e := range s.m {
		p := st.Pane(id)
		switch live := p != nil && p.Agent != nil; {
		case live && !e.Seen:
			e.Seen = true
			s.m[id] = e
			changed = true
		case !live && (e.Seen || now-e.At > purposeGrace):
			delete(s.m, id)
			changed = true
		}
	}
	if changed {
		s.persist()
	}
}

// persist writes the map (s.mu held); best-effort: a failed write costs only durability.
func (s *PurposeStore) persist() {
	b, _ := json.Marshal(s.m)
	if os.MkdirAll(filepath.Dir(s.path), 0o700) == nil {
		fsx.WritePrivate(s.path, b)
	}
}
