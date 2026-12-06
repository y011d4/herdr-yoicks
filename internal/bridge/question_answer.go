package bridge

// POST /api/panes/:id/answer: answers a Claude Code pane's dialog by its keys, as the user would on the PC, each key
// sent only once a screen read shows what it is for, and the next decided only once the screen has moved on
// (question_keys.go decides). It never sends a key blind: a screen that isn't what the answer expects (the PC answered
// first, another question came) stops it with 409 question_changed. Three bodies:
//
//   - {id, answers: [{pick, text?, notes?}]}: the open AskUserQuestion (question.go) answered, one per question in order
//   - {id, chat}: Chat about this: the questions refused, then, once the worker's turn has ended, chat told it
//   - {prompt, press, text?}: a prompt read off the screen (a permission): press, as /input's press, checked against
//     prompt (promptIdentity); text then told it once its turn has ended, as Claude Code's "No" ends it
//
// One answer at a time per pane (/input's press included): another is a 409 answer_in_progress.

import (
	"bytes"
	"encoding/json"
	"errors"
	"net/http"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode"
)

const (
	askMaxKeys  = 60
	askMaxTime  = 15 * time.Second
	askRespond  = 2 * time.Second        // how long the screen may take to show a key
	askPoll     = 50 * time.Millisecond  // a read while it hasn't
	askSteady   = 30 * time.Millisecond  // a changed screen is read again after this: the same, it is drawn
	askTellWait = 2 * time.Minute        // the worker's turn ending, before a chat or a permission's text goes
	askTellPoll = 250 * time.Millisecond // a look at it meanwhile
	askTextMax  = 1000                   // a text or notes typed into the dialog, in characters
)

type answerBody struct {
	ID      string      `json:"id"`
	Answers []askAnswer `json:"answers"`
	Chat    *string     `json:"chat"`
	Prompt  *string     `json:"prompt"`
	Press   string      `json:"press"`
	Text    string      `json:"text"`
}

// askConflict is a 409 question_changed: step is the question it was at (len(questions): the review).
type askConflict struct {
	errorBody
	Step int `json:"step"`
}

func (s *server) answerPane(w http.ResponseWriter, r *http.Request, paneID string) {
	raw := readBodyRaw(w, r)
	if raw == nil {
		return
	}
	var b answerBody
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&b); err != nil {
		jsonError(w, http.StatusBadRequest, "invalid_params", err.Error())
		return
	}
	tell := tellText(b.Text) // what goes to the worker as a message once its turn has ended
	switch {
	case b.Prompt != nil:
		if *b.Prompt == "" || len(b.Press) != 1 || b.Press[0] < '1' || b.Press[0] > '9' || b.ID != "" || b.Answers != nil || b.Chat != nil {
			jsonError(w, http.StatusBadRequest, "invalid_params", "a prompt's answer: {prompt, press (a digit), text?}")
			return
		}
	case b.ID == "" || (b.Answers == nil) == (b.Chat == nil) || b.Press != "" || b.Text != "":
		jsonError(w, http.StatusBadRequest, "invalid_params", "a question's answer: {id, answers} or {id, chat}")
		return
	case b.Chat != nil:
		if tell = tellText(*b.Chat); tell == "" {
			jsonError(w, http.StatusBadRequest, "invalid_params", "chat: what to tell it")
			return
		}
	}
	if _, busy := s.answering.LoadOrStore(paneID, true); busy {
		jsonError(w, http.StatusConflict, "answer_in_progress", "another answer is being typed into this pane")
		return
	}
	unlock := sync.OnceFunc(func() { s.answering.Delete(paneID) }) // once typed: a message goes by agent.prompt
	defer unlock()
	account, seq := "", 0.0 // what a message is checked against before it goes: the pane may run another agent by then
	if tell != "" {
		if account, _ = paneAccount(s.rpc, paneID); account == "" {
			jsonError(w, http.StatusConflict, "account_unknown", "this pane's Claude account can't be told, so nothing can be told its agent")
			return
		}
		raw, err := s.rpc("agent.get", map[string]any{"target": paneID})
		if err != nil {
			herdrFailure(w, err)
			return
		}
		seq = num(agentFromResult(raw)["state_change_seq"])
	}
	if b.Prompt != nil {
		s.answerPrompt(w, paneID, *b.Prompt, b.Press, tell, account, seq, unlock)
		return
	}
	q, err := s.openQuestion(paneID)
	if err != nil {
		herdrFailure(w, err)
		return
	}
	if q == nil || q.ID != b.ID {
		answerConflict(w, 0, "the question was answered or replaced")
		return
	}
	if b.Answers != nil {
		if err := checkAnswers(q.Questions, b.Answers); err != nil {
			jsonError(w, http.StatusBadRequest, "invalid_params", err.Error())
			return
		}
	}
	info, err := s.paneInfo(paneID) // the screen's size: never a visible read, which can be a stale viewport
	if err != nil {
		herdrFailure(w, err)
		return
	}
	params := map[string]any{"pane_id": paneID, "source": "visible", "format": "ansi"}
	screenRead(params, info)
	read := func() (string, error) {
		raw, err := s.rpc("pane.read", params)
		text, _ := paneReadText(raw).(string)
		return text, err
	}
	send := func(k askKey) error {
		if k.paste != "" {
			_, err := s.rpc("pane.send_input", map[string]any{"pane_id": paneID, "text": k.paste})
			return err
		}
		_, err := s.rpc("pane.send_text", map[string]any{"pane_id": paneID, "text": k.raw})
		return err
	}
	keys, step, err := askDrive(s.clock, read, send, q.Questions, b.Answers, b.Chat != nil)
	var ae *askError
	switch {
	case errors.As(err, &ae):
		logf("[answer] %s on %s: stopped at question %d after %d keys", q.ID, paneID, step, keys)
		answerConflict(w, step, ae.msg)
		return
	case err != nil:
		herdrFailure(w, err)
		return
	}
	logf("[answer] %s on %s: %d questions, %d keys, chat %v", q.ID, paneID, len(q.Questions), keys, b.Chat != nil)
	if b.Answers != nil {
		s.noteAnswer(paneID, askedText(q.Questions), askAnswers(b.Answers))
	}
	unlock()
	if b.Chat != nil && !s.tellAfterTurn(paneID, account, tell, seq) {
		jsonError(w, http.StatusBadGateway, "not_delivered", "the questions were refused, but the message didn't reach the agent")
		return
	}
	jsonOK(w, okWith(struct{}{}))
}

func answerConflict(w http.ResponseWriter, step int, msg string) {
	writeJSON(w, http.StatusConflict, askConflictBody(step, msg))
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
		herdrFailure(w, err)
		return
	}
	if live != prompt {
		jsonError(w, http.StatusConflict, "prompt_changed", "the prompt changed before the answer was sent")
		return
	}
	if _, err := s.rpc("pane.send_text", map[string]any{"pane_id": paneID, "text": digit}); err != nil {
		herdrFailure(w, err)
		return
	}
	logf("[answer] a prompt on %s: pressed, text %v", paneID, text != "")
	s.notePrompt(paneID, shown, digit)
	unlock()
	if text != "" && !s.tellAfterTurn(paneID, account, text, seq) {
		jsonError(w, http.StatusBadGateway, "not_delivered", "the answer was pressed, but the message didn't reach the agent")
		return
	}
	jsonOK(w, okWith(struct{}{}))
}

// tellAfterTurn gives the agent in pane text once the turn the answer left it in has ended (the questions refused, a
// permission denied), looked at each askTellPoll on the server's clock; only to an agent of account, the one it ran as
// the answer began. Blocked under another state_change_seq than seq, its own then, is a new question (the refusal
// invites one), which takes no message: not told, at once; nor is it with the dialog still up after askRespond*5, or
// no end within askTellWait.
func (s *server) tellAfterTurn(pane, account, text string, seq float64) bool {
	start := s.clock.Now()
	for {
		raw, err := s.rpc("agent.get", map[string]any{"target": pane})
		if err != nil {
			return false
		}
		a, waited := agentFromResult(raw), s.clock.Now().Sub(start)
		switch st := a["agent_status"]; {
		case st == "done" || st == "idle":
			if _, err := ownAgentPane(s.rpc, pane, account); err != nil {
				return false
			}
			return promptTaken(s.rpc, pane, text)
		case st == "blocked" && (num(a["state_change_seq"]) != seq || waited >= askRespond*5), waited >= askTellWait:
			return false
		}
		<-s.clock.After(askTellPoll)
	}
}

// tellText is a message for the agent: trimmed, its control characters spaces but its line breaks and tabs (a
// bracketed paste's end marker can't turn the rest into keys).
func tellText(s string) string {
	return jsTrim(strings.Map(func(r rune) rune {
		if unicode.IsControl(r) && r != '\n' && r != '\t' {
			return ' '
		}
		return r
	}, s))
}

// checkAnswers checks each answer against its question and makes its text and notes one line (the dialog's field
// takes Enter as done), with no control character (a paste's end marker among them).
func checkAnswers(qs []AskQuestion, as []askAnswer) error {
	if len(as) != len(qs) {
		return errors.New("answers: one per question, in order")
	}
	for i, q := range qs {
		a := &as[i]
		a.Text, a.Notes = oneLine(a.Text), oneLine(a.Notes)
		if len([]rune(a.Text)) > askTextMax || len([]rune(a.Notes)) > askTextMax {
			return errors.New("answers: a text or notes too long")
		}
		for j, p := range a.Pick {
			if !slices.ContainsFunc(q.Options, func(o AskOption) bool { return o.Label == p }) || slices.Index(a.Pick, p) != j {
				return errors.New("answers: a pick that isn't one of its question's options")
			}
		}
		picked := len(a.Pick)
		if a.Text != "" {
			picked++
		}
		switch {
		case len(q.Options) > 8:
			return errors.New("answers: a question with more than 8 options")
		case hasPreview(q) && (q.MultiSelect || len(a.Pick) != 1 || a.Text != ""):
			return errors.New("answers: a question with previews takes one pick, and notes")
		case !hasPreview(q) && a.Notes != "":
			return errors.New("answers: notes only go with a question's previews")
		case q.MultiSelect && picked == 0, !q.MultiSelect && picked != 1:
			return errors.New("answers: a pick or a text per question (one for a single-select one)")
		}
	}
	return nil
}

// askDrive types the answer into the dialog read() shows (or refuses its questions, chat), one key at a time
// (askNext's), each after a read that shows what it is for: never two on one screen. keys: how many went; step: the
// question it was at.
func askDrive(c clock, read func() (string, error), send func(askKey) error, qs []AskQuestion, as []askAnswer, chat bool) (keys, step int, err error) {
	start := c.Now()
	screen, err := read()
	if err != nil {
		return 0, 0, err
	}
	n, expect := len(qs), -2 // the tab the screen should show next (-2: any): one the keys didn't move to stops it
	for qi := 0; ; {
		s := parseAsk(screen)
		tab := askTab(s, qs)
		if expect != -2 && tab != expect {
			return keys, min(qi, n), askErr("the dialog moved on without this answer (answered on the PC?)")
		}
		key, advance, done, err := askNext(s, qs, as, qi, chat)
		switch {
		case err != nil:
			return keys, min(qi, n), err
		case done:
			return keys, n, nil
		case keys == askMaxKeys || c.Now().Sub(start) >= askMaxTime:
			return keys, min(qi, n), askErr("gave up after %d keys", keys)
		}
		if err := send(key); err != nil {
			return keys, min(qi, n), err
		}
		keys++
		switch {
		case key == keyLeft:
			expect = tab - 1
		case key == keyRight:
			expect = tab + 1
		case advance && (chat || tab == n || n == 1 && !qs[0].MultiSelect):
			expect = -2 // the dialog closes (one single-select question may show a review)
		case advance:
			expect = tab + 1 // the next question, or the review
		default:
			expect = tab
		}
		if advance {
			qi++
		}
		if screen, err = askSettle(c, read, askRegion(screen)); err != nil {
			return keys, min(qi, len(qs)), err
		}
	}
}

// askSettle reads the screen until the dialog's part of it is no longer before, and the same on a second read
// askSteady later (drawn, not half way): what the next key is decided on.
func askSettle(c clock, read func() (string, error), before string) (string, error) {
	end := c.Now().Add(askRespond)
	for {
		screen, err := read()
		if err != nil {
			return "", err
		}
		if now := askRegion(screen); now != before {
			<-c.After(askSteady)
			again, err := read()
			if err != nil {
				return "", err
			}
			if askRegion(again) == now {
				return again, nil
			}
		}
		if !c.Now().Before(end) {
			return "", askErr("the screen didn't show the last key")
		}
		<-c.After(askPoll)
	}
}

// promptLive is the identity of the prompt on the pane's live screen, "" when none is answerable (parsePrompt, as the
// client gates it).
func (s *server) promptLive(paneID string) (string, *ParsedPrompt, error) {
	// no best effort: without the screen's size it would read visible, which can be a stale menu on a
	// scrolled-up desktop
	info, err := s.paneInfo(paneID)
	if err != nil {
		return "", nil, err
	}
	params := map[string]any{"pane_id": paneID, "source": "visible", "format": "ansi"}
	screenRead(params, info)
	raw, err := s.rpc("pane.read", params)
	if err != nil {
		return "", nil, err
	}
	screen, _ := paneReadText(raw).(string)
	if stripped := stripAnsi(screen); parsePrompt(stripped) != nil {
		return promptIdentity(stripped), parsePrompt(stripped), nil
	}
	return "", nil, nil
}

// answerTyping answers 409 while an answer is being typed into the pane (true then): other input would go into its
// dialog.
func (s *server) answerTyping(w http.ResponseWriter, paneID string) bool {
	if _, busy := s.answering.Load(paneID); !busy {
		return false
	}
	jsonError(w, http.StatusConflict, "answer_in_progress", "an answer is being typed into this pane")
	return true
}
