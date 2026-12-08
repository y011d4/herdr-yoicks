package bridge

// GET /api/panes/:id/question: the question a blocked Claude Code pane waits on, whole, from its transcript. Claude
// Code writes AskUserQuestion's tool_use (every question, option, description, preview and multiSelect) before it
// draws the dialog, and its tool_result once answered (or refused: Chat about this, Esc), checked live on 2.1.332.
// A screen read shows only the tab on show, so the web reads this; it reads the screen (parsePrompt) where this has
// nothing: a permission prompt, a Codex pane, a transcript not on this host. question_answer.go answers it.

import (
	"net/http"

	"github.com/y011d4/herdr-yoicks/internal/transcript"
)

// PaneQuestion is the pane's open AskUserQuestion: its tool_use id and its questions; id "" for none.
type PaneQuestion struct {
	ID        string        `json:"id"`
	Questions []AskQuestion `json:"questions,omitempty"`
}

// openQuestion is the last AskUserQuestion of the pane's transcript while no tool_result answers it; nil for none (or
// no transcript of it on this host). The transcript is the pane's own session's (herdr's agent_session, under its
// account's config dir: resolvePaneTranscript), never one guessed.
func (s *server) openQuestion(paneID string) (*PaneQuestion, error) {
	_, file, err := s.resolvePaneTranscript(paneID)
	if err != nil || file == "" {
		return nil, err
	}
	var open *TimelineItem
	items := transcript.ReadTail(file, transcriptInitialItems).Items
	for i := range items {
		switch it := &items[i]; {
		case it.Kind == "tool_use" && it.Name == "AskUserQuestion":
			open = it
		case it.Kind == "tool_result" && open != nil && it.ForID != nil && *it.ForID == open.ID:
			open = nil
		}
	}
	if open == nil || open.ID == "" || len(open.Ask) == 0 {
		return nil, nil
	}
	return &PaneQuestion{ID: open.ID, Questions: open.Ask}, nil
}

// paneQuestion answers the open question while the State has the pane blocked; {id: ""} otherwise.
func (s *server) paneQuestion(w http.ResponseWriter, paneID string) {
	var p *PaneNode
	if st := s.client.State(); st != nil {
		p = st.Pane(paneID)
	}
	if p == nil || p.Agent == nil || p.Agent.Status != "blocked" {
		jsonOK(w, PaneQuestion{})
		return
	}
	q, err := s.openQuestion(paneID)
	if err != nil {
		herdrFailure(w, err)
		return
	}
	if q == nil {
		q = &PaneQuestion{}
	}
	jsonOK(w, q)
}
