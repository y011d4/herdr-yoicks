package app

// GET /api/panes/:id/question: the question a blocked Claude Code pane waits on, whole, from its transcript. Claude
// Code writes AskUserQuestion's tool_use (every question, option, description, preview and multiSelect) before it
// draws the dialog, and its tool_result once answered (or refused: Chat about this, Esc), checked live on 2.1.332.
// A screen read shows only the tab on show, so the web reads this; it reads the screen (question.ParsePrompt) where this has
// nothing: a permission prompt, a Codex pane, a transcript not on this host. question_answer.go answers it.

import (
	"net/http"

	"github.com/y011d4/herdr-yoicks/internal/httpapi"
	"github.com/y011d4/herdr-yoicks/internal/model"
	"github.com/y011d4/herdr-yoicks/internal/question"
	"github.com/y011d4/herdr-yoicks/internal/transcript"
)

// PaneQuestion is the pane's open AskUserQuestion: its tool_use id and its questions; id "" for none.
type PaneQuestion struct {
	ID        string              `json:"id"`
	Questions []model.AskQuestion `json:"questions,omitempty"`
}

// openQuestion is the pane's open AskUserQuestion (question.Open); nil for none (or no transcript of it on this host).
// The transcript is the pane's own session's (herdr's agent_session, under its account's config dir:
// resolvePaneTranscript), never one guessed.
func (s *server) openQuestion(paneID string) (*PaneQuestion, error) {
	_, file, _, err := s.resolvePaneTranscript(paneID)
	if err != nil || file == "" {
		return nil, err
	}
	open := question.Open(transcript.ReadTail(file, transcriptInitialItems).Items)
	if open == nil {
		return nil, nil
	}
	return &PaneQuestion{ID: open.ID, Questions: open.Ask}, nil
}

// paneQuestion answers the open question while the State has the pane blocked; {id: ""} otherwise.
func (s *server) paneQuestion(w http.ResponseWriter, paneID string) {
	var p *model.PaneNode
	if st := s.state(); st != nil {
		p = st.Pane(paneID)
	}
	if p == nil || p.Agent == nil || p.Agent.Status != "blocked" {
		httpapi.JSONOK(w, PaneQuestion{})
		return
	}
	q, err := s.openQuestion(paneID)
	if err != nil {
		httpapi.HerdrFailure(w, err)
		return
	}
	if q == nil {
		q = &PaneQuestion{}
	}
	httpapi.JSONOK(w, q)
}
