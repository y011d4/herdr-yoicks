package app

// POST /api/panes/:id/answer: answers a Claude Code pane's dialog by its keys (question.Drive), as the user would on
// the PC. A screen that isn't what the answer expects (the PC answered first, another question came) stops it with
// 409 question_changed. Three bodies:
//
//   - {id, answers: [{pick, text?, notes?}]}: the open AskUserQuestion (question.go) answered, one per question in order
//   - {id, chat}: Chat about this: the questions refused, then, once the worker's turn has ended, chat told it
//   - {prompt, press, text?}: a prompt read off the screen (a permission): press, as /input's press, checked against
//     prompt (question.PromptIdentity); text then told it once its turn has ended, as Claude Code's "No" ends it
//
// One answer at a time per pane (/input's press included): another is a 409 answer_in_progress.

import (
	"bytes"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"sync"
	"time"
	"unicode"

	"github.com/y011d4/herdr-yoicks/internal/account"
	"github.com/y011d4/herdr-yoicks/internal/herdr"
	"github.com/y011d4/herdr-yoicks/internal/httpapi"
	"github.com/y011d4/herdr-yoicks/internal/model"
	"github.com/y011d4/herdr-yoicks/internal/question"
	"github.com/y011d4/herdr-yoicks/internal/worker"
)

const (
	askTellWait = 2 * time.Minute        // the worker's turn ending, before a chat or a permission's text goes
	askTellPoll = 250 * time.Millisecond // a look at it meanwhile
)

type answerBody struct {
	ID      string            `json:"id"`
	Answers []question.Answer `json:"answers"`
	Chat    *string           `json:"chat"`
	Prompt  *string           `json:"prompt"`
	Press   string            `json:"press"`
	Text    string            `json:"text"`
}

// askConflict is a 409 question_changed: step is the question it was at (len(questions): the review).
type askConflict struct {
	httpapi.ErrorBody
	Step int `json:"step"`
}

func (s *server) answerPane(w http.ResponseWriter, r *http.Request, paneID string) {
	raw := httpapi.ReadBodyRaw(w, r)
	if raw == nil {
		return
	}
	var b answerBody
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&b); err != nil {
		httpapi.JSONError(w, http.StatusBadRequest, "invalid_params", err.Error())
		return
	}
	tell := tellText(b.Text) // what goes to the worker as a message once its turn has ended
	switch {
	case b.Prompt != nil:
		if *b.Prompt == "" || len(b.Press) != 1 || b.Press[0] < '1' || b.Press[0] > '9' || b.ID != "" || b.Answers != nil || b.Chat != nil {
			httpapi.JSONError(w, http.StatusBadRequest, "invalid_params", "a prompt's answer: {prompt, press (a digit), text?}")
			return
		}
	case b.ID == "" || (b.Answers == nil) == (b.Chat == nil) || b.Press != "" || b.Text != "":
		httpapi.JSONError(w, http.StatusBadRequest, "invalid_params", "a question's answer: {id, answers} or {id, chat}")
		return
	case b.Chat != nil:
		if tell = tellText(*b.Chat); tell == "" {
			httpapi.JSONError(w, http.StatusBadRequest, "invalid_params", "chat: what to tell it")
			return
		}
	}
	if _, busy := s.answering.LoadOrStore(paneID, true); busy {
		httpapi.JSONError(w, http.StatusConflict, "answer_in_progress", "another answer is being typed into this pane")
		return
	}
	unlock := sync.OnceFunc(func() { s.answering.Delete(paneID) }) // once typed: a message goes by agent.prompt
	defer unlock()
	acct, seq := "", 0.0 // what a message is checked against before it goes: the pane may run another agent by then
	if tell != "" {
		if acct, _ = account.OfPane(s.rpc, paneID); acct == "" {
			httpapi.JSONError(w, http.StatusConflict, "account_unknown", "this pane's Claude account can't be told, so nothing can be told its agent")
			return
		}
		raw, err := s.rpc("agent.get", map[string]any{"target": paneID})
		if err != nil {
			httpapi.HerdrFailure(w, err)
			return
		}
		seq = num(model.AgentFromResult(raw)["state_change_seq"])
	}
	if b.Prompt != nil {
		s.answerPrompt(w, paneID, *b.Prompt, b.Press, tell, acct, seq, unlock)
		return
	}
	q, err := s.openQuestion(paneID)
	if err != nil {
		httpapi.HerdrFailure(w, err)
		return
	}
	if q == nil || q.ID != b.ID {
		answerConflict(w, 0, "the question was answered or replaced")
		return
	}
	if b.Answers != nil {
		if err := question.CheckAnswers(q.Questions, b.Answers); err != nil {
			httpapi.JSONError(w, http.StatusBadRequest, "invalid_params", err.Error())
			return
		}
	}
	info, err := herdr.GetPane(s.rpc, paneID) // the screen's size: never a visible read, which can be a stale viewport
	if err != nil {
		httpapi.HerdrFailure(w, err)
		return
	}
	params := map[string]any{"pane_id": paneID, "source": "visible", "format": "ansi"}
	herdr.ScreenRead(params, info)
	read := func() (string, error) {
		raw, err := s.rpc("pane.read", params)
		text, _ := model.PaneReadText(raw).(string)
		return text, err
	}
	send := func(k question.Key) error {
		if k.Paste != "" {
			_, err := s.rpc("pane.send_input", map[string]any{"pane_id": paneID, "text": k.Paste})
			return err
		}
		_, err := s.rpc("pane.send_text", map[string]any{"pane_id": paneID, "text": k.Raw})
		return err
	}
	keys, step, err := question.Drive(s.clock, read, send, q.Questions, b.Answers, b.Chat != nil)
	var qe *question.Error
	switch {
	case errors.As(err, &qe):
		logf("[answer] %s on %s: stopped at question %d after %d keys", q.ID, paneID, step, keys)
		answerConflict(w, step, qe.Error())
		return
	case err != nil:
		httpapi.HerdrFailure(w, err)
		return
	}
	logf("[answer] %s on %s: %d questions, %d keys, chat %v", q.ID, paneID, len(q.Questions), keys, b.Chat != nil)
	if b.Answers != nil {
		s.noteAnswer(paneID, askedText(q.Questions), askAnswers(b.Answers))
	}
	unlock()
	if b.Chat != nil && !s.tellAfterTurn(paneID, acct, tell, seq) {
		httpapi.JSONError(w, http.StatusBadGateway, "not_delivered", "the questions were refused, but the message didn't reach the agent")
		return
	}
	httpapi.JSONOK(w, httpapi.OKWith(struct{}{}))
}

func answerConflict(w http.ResponseWriter, step int, msg string) {
	httpapi.WriteJSON(w, http.StatusConflict, askConflictBody(step, msg))
}

func askConflictBody(step int, msg string) askConflict {
	var b askConflict
	b.Error.Code, b.Error.Message, b.Step = "question_changed", msg, step
	return b
}

// answerPrompt presses digit on the prompt the screen shows when it is still prompt, then tells the agent text.
func (s *server) answerPrompt(w http.ResponseWriter, paneID, prompt, digit, text, account string, seq float64, unlock func()) {
	live, shown, err := s.promptLive(paneID)
	if err != nil {
		httpapi.HerdrFailure(w, err)
		return
	}
	if live != prompt {
		httpapi.JSONError(w, http.StatusConflict, "prompt_changed", "the prompt changed before the answer was sent")
		return
	}
	if _, err := s.rpc("pane.send_text", map[string]any{"pane_id": paneID, "text": digit}); err != nil {
		httpapi.HerdrFailure(w, err)
		return
	}
	logf("[answer] a prompt on %s: pressed, text %v", paneID, text != "")
	s.notePrompt(paneID, shown, digit)
	unlock()
	if text != "" && !s.tellAfterTurn(paneID, account, text, seq) {
		httpapi.JSONError(w, http.StatusBadGateway, "not_delivered", "the answer was pressed, but the message didn't reach the agent")
		return
	}
	httpapi.JSONOK(w, httpapi.OKWith(struct{}{}))
}

// tellAfterTurn gives the agent in pane text once the turn the answer left it in has ended (the questions refused, a
// permission denied), looked at each askTellPoll on the server's clock; only to an agent of account, the one it ran as
// the answer began. Blocked under another state_change_seq than seq, its own then, is a new question (the refusal
// invites one), which takes no message: not told, at once; nor is it with the dialog still up after
// question.Respond*5, or no end within askTellWait.
func (s *server) tellAfterTurn(pane, account, text string, seq float64) bool {
	start := s.clock.Now()
	for {
		raw, err := s.rpc("agent.get", map[string]any{"target": pane})
		if err != nil {
			return false
		}
		a, waited := model.AgentFromResult(raw), s.clock.Now().Sub(start)
		switch st := a["agent_status"]; {
		case st == "done" || st == "idle":
			if _, err := worker.OwnPane(s.rpc, pane, account); err != nil {
				return false
			}
			// on its own, as a phone's message goes: Claude Code 2.1.339's Esc leaves the dialog's typed texts there
			if _, err := s.rpc("pane.send_text", map[string]any{"pane_id": pane, "text": worker.ComposerClear}); err != nil {
				return false
			}
			return worker.PromptTaken(s.rpc, pane, text)
		case st == "blocked" && (num(a["state_change_seq"]) != seq || waited >= question.Respond*5), waited >= askTellWait:
			return false
		}
		<-s.clock.After(askTellPoll)
	}
}

// tellText is a message for the agent: trimmed, its control characters spaces but its line breaks and tabs (a
// bracketed paste's end marker can't turn the rest into keys).
func tellText(s string) string {
	return model.JSTrim(strings.Map(func(r rune) rune {
		if unicode.IsControl(r) && r != '\n' && r != '\t' {
			return ' '
		}
		return r
	}, s))
}

// promptLive is the identity of the prompt on the pane's live screen, "" when none is answerable (ParsePrompt, as the
// client gates it).
func (s *server) promptLive(paneID string) (string, *question.ParsedPrompt, error) {
	// no best effort: without the screen's size it would read visible, which can be a stale menu on a
	// scrolled-up desktop
	info, err := herdr.GetPane(s.rpc, paneID)
	if err != nil {
		return "", nil, err
	}
	params := map[string]any{"pane_id": paneID, "source": "visible", "format": "ansi"}
	herdr.ScreenRead(params, info)
	raw, err := s.rpc("pane.read", params)
	if err != nil {
		return "", nil, err
	}
	screen, _ := model.PaneReadText(raw).(string)
	if stripped := model.StripANSI(screen); question.ParsePrompt(stripped) != nil {
		return question.PromptIdentity(stripped), question.ParsePrompt(stripped), nil
	}
	return "", nil, nil
}

// answerTyping answers 409 while an answer is being typed into the pane (true then): other input would go into its
// dialog.
func (s *server) answerTyping(w http.ResponseWriter, paneID string) bool {
	if _, busy := s.answering.Load(paneID); !busy {
		return false
	}
	httpapi.JSONError(w, http.StatusConflict, "answer_in_progress", "an answer is being typed into this pane")
	return true
}
