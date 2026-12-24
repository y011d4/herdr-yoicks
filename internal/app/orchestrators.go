package app

import (
	"net/http"
	"slices"

	"github.com/y011d4/herdr-yoicks/internal/desk"
	"github.com/y011d4/herdr-yoicks/internal/httpapi"
	"github.com/y011d4/herdr-yoicks/internal/model"
)

// interrupted is POST …/interrupt's answer: the user's message taken back, for the composer (Interrupt), when there is one.
type interrupted struct {
	Restore *model.SentMessage `json:"restore,omitempty"`
}

// sent is POST …/send's answer: the message's id, its outbox entry's.
type sent struct {
	ID string `json:"id"`
}

// stringMap is a body's answers: an object of strings, or nil when absent; false for anything else.
func stringMap(v any) (map[string]any, bool) {
	if v == nil {
		return nil, true
	}
	m, ok := v.(map[string]any)
	for _, s := range m {
		if _, isText := s.(string); !isText {
			return nil, false
		}
	}
	return m, ok
}

// headlessRoute is POST /api/orchestrators/:name/<action>: a configured orchestrator by name (its dir and env come from
// config, never from the request), the bridge's own child.
func (s *server) headlessRoute(w http.ResponseWriter, r *http.Request, m []string) {
	name, ok := httpapi.DecodePathSegment(m[1])
	if !ok {
		name = "null"
	}
	h, action := s.headless[name], m[2]
	if !ok || !slices.ContainsFunc(s.cfg.Orchestrators, func(d desk.OrchestratorDef) bool { return d.Name == name }) {
		httpapi.JSONError(w, http.StatusNotFound, "not_found", "no orchestrator named "+name)
		return
	}
	var err error
	switch action {
	case "start":
		err = h.Start()
	case "clear":
		err = h.Clear()
	case "send":
		body := httpapi.ReadBodyMax(w, r, httpapi.BodyLimit+2*maxImageBytes) // base64 is 4/3 of the images
		if body == nil {
			return
		}
		text, _ := body["text"].(string)
		if len(text) > httpapi.BodyLimit { // text keeps its own limit: the line must fit a chat read
			httpapi.JSONError(w, http.StatusRequestEntityTooLarge, "bad_request", "text too large")
			return
		}
		images, ierr := imageBlocks(body["images"])
		if ierr != nil {
			httpapi.SendError(w, ierr)
			return
		}
		// with question (the one open: its Chat about this), with answers (its panel's so far); without, 409 while one is open
		question, isText := body["question"].(string)
		answers, ok := stringMap(body["answers"])
		if model.JSTrim(text) == "" && len(images) == 0 || !ok || body["question"] != nil && !isText {
			httpapi.JSONError(w, http.StatusBadRequest, "invalid_params", "text must be a non-empty string, or images given; question, if any, an id; answers, if any, question → label")
			return
		}
		var id string
		if id, err = h.Send(text, images, answers, question); err == nil {
			httpapi.JSONOK(w, httpapi.OKWith(sent{id}))
			return
		}
	case "answer":
		// {id, answers: {question: label(s)}} answers the pending question; {id, deny: message} refuses
		// it; {id, chat: true, answers?: those given so far} is Claude Code's "Chat about this"; {id,
		// defer: true} puts it off (headless.deferred), where {id, answers} still answers it (as a
		// message) and {id, dismiss: true} drops it
		body := httpapi.ReadBody(w, r)
		if body == nil {
			return
		}
		id, _ := body["id"].(string)
		answers, ok := stringMap(body["answers"])
		deny, isText := body["deny"].(string)
		chat, later, dismiss := body["chat"] == true, body["defer"] == true, body["dismiss"] == true
		said := 0 // one of them
		for _, is := range []bool{answers != nil && !chat, isText, chat, later, dismiss} {
			if is {
				said++
			}
		}
		switch {
		case id == "" || !ok || said != 1:
			httpapi.JSONError(w, http.StatusBadRequest, "invalid_params", "an id, and one of answers (question → label), deny (a message), chat: true, defer: true or dismiss: true")
			return
		case chat:
			err = h.Chat(id, answers)
		case later:
			err = h.Defer(id)
		case dismiss:
			err = h.Dismiss(id)
		default:
			err = h.Answer(id, answers, deny)
		}
	case "interrupt":
		// {} stops the turn and takes back the user's last message; {message: its id} takes back that one only while it
		// waits its turn, and with unanswered: true also, stopping it, while its turn has no answer yet
		body := httpapi.ReadBody(w, r)
		if body == nil {
			return
		}
		id, isText := body["message"].(string)
		unanswered, isBool := body["unanswered"].(bool)
		if body["message"] != nil && id == "" || body["unanswered"] != nil && !isBool || unanswered && !isText {
			httpapi.JSONError(w, http.StatusBadRequest, "invalid_params", "message, if any, must be a message's id; unanswered, if any, a boolean beside it")
			return
		}
		when := stopAlways
		if unanswered {
			when = stopUnanswered
		} else if isText {
			when = stopNever
		}
		var back *model.SentMessage
		if back, err = h.Interrupt(r.Context(), id, when); err == nil {
			httpapi.JSONOK(w, httpapi.OKWith(interrupted{back}))
			return
		}
	case "model": // {model: one of headless.models' values}
		body := httpapi.ReadBody(w, r)
		if body == nil {
			return
		}
		model, _ := body["model"].(string)
		err = h.SetModel(model)
	case "compact": // {focus?: its instructions}
		body := httpapi.ReadBody(w, r)
		if body == nil {
			return
		}
		focus, ok := body["focus"].(string)
		if !ok && body["focus"] != nil {
			httpapi.JSONError(w, http.StatusBadRequest, "invalid_params", "focus, if any, must be a string")
			return
		}
		err = h.Compact(focus)
	case "stop":
		err = h.Stop()
	case "reload":
		err = h.Reload()
	case "undelivered": // {id, resend: true} sends a message its child never took in again; {id, dismiss: true} drops it
		body := httpapi.ReadBody(w, r)
		if body == nil {
			return
		}
		id, _ := body["id"].(string)
		resend, dismiss := body["resend"] == true, body["dismiss"] == true
		if id == "" || resend == dismiss {
			httpapi.JSONError(w, http.StatusBadRequest, "invalid_params", "an id, and resend: true or dismiss: true")
			return
		}
		err = h.Undelivered(id, resend)
	}
	if err != nil {
		httpapi.SendError(w, err)
		return
	}
	if action == "start" || action == "clear" { // the pane to follow (its name too, as for an agent start)
		httpapi.JSONOK(w, struct {
			OK     bool   `json:"ok"`
			PaneID string `json:"paneId"`
			Name   string `json:"name"`
		}{true, "hl:" + h.def.Name, h.def.Name})
		return
	}
	httpapi.JSONOK(w, httpapi.OKWith(struct{}{}))
}
