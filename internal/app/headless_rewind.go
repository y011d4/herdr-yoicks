package app

// Rewind: a Desk goes on from right before one of the user's messages, in a new session: a copy of its transcript up to
// there, resumed as any (the state a crash right before that message would have left; no flag of Claude Code's for it). The
// old session's file is only read.

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"time"

	"github.com/y011d4/herdr-yoicks/internal/fsx"
	"github.com/y011d4/herdr-yoicks/internal/model"
	"github.com/y011d4/herdr-yoicks/internal/transcript"
)

// rewindWait is how long the copy's child may take to say it runs.
const rewindWait = 10 * time.Second

func rewindError(msg string) error {
	return &model.LifecycleError{Status: 409, Code: "rewind_failed", Message: msg}
}

// before is what the transcript b says before the user's message id (its line's uuid, or its attachment's source_uuid
// when it was written into a turn), and the questions asked there. Without the queue-operation lines: they have a
// waiting message's words ahead of its own line.
func before(b []byte, id string) (part []byte, asked [][]model.AskQuestion, err error) {
	said := false
	for line := range bytes.Lines(b) {
		var l struct {
			Type, UUID string
			Attachment struct {
				Source string `json:"source_uuid"`
			}
		}
		json.Unmarshal(line, &l)
		switch {
		case l.Type == "user" && l.UUID == id || l.Attachment.Source == id:
			if !said {
				return nil, nil, rewindError("nothing was said before that message: Clear begins a fresh session")
			}
			return part, asked, nil
		case l.Type == "queue-operation":
			continue
		case l.Type == "assistant" && bytes.Contains(line, []byte(`"AskUserQuestion"`)):
			for _, it := range transcript.NormalizeLine(string(line)) {
				asked = append(asked, it.Ask)
			}
		}
		said = said || l.Type == "user" || l.Type == "assistant"
		part = append(part, line...)
	}
	return nil, nil, rewindError("that message isn't in the Desk's conversation")
}

// Rewind begins it again on the conversation before the user's message id, between turns only. Its workers' news still
// comes (as over a Reload), and of the questions put off those asked before the message stay. A copy that can't be made
// stops nothing; one Claude Code doesn't resume is taken away again, and the old session goes on.
func (r *headlessRunner) Rewind(id string) error {
	r.op.Lock()
	defer r.op.Unlock()
	file, sid := r.transcriptFile(), newUUID()
	b, err := os.ReadFile(file)
	if err != nil {
		return rewindError("its conversation can't be read: " + err.Error())
	}
	part, asked, err := before(b, id)
	if err != nil {
		return err
	}
	r.mu.Lock()
	old := r.sessionID
	r.mu.Unlock()
	copied := filepath.Join(filepath.Dir(file), sid+".jsonl")
	err = fsx.WritePrivate(copied, bytes.ReplaceAll(part, []byte(`"sessionId":"`+old+`"`), []byte(`"sessionId":"`+sid+`"`)))
	if err == nil {
		err = r.stopBetweenTurns("go back")
	}
	if err != nil {
		os.Remove(copied)
		return err
	}
	acked := make(chan string, 1)
	r.mu.Lock()
	deferred, was := slices.Clone(r.deferred), r.model // a Dismiss changes r.deferred in place
	r.resetLocked()
	r.sessionID = sid
	r.deferred = slices.DeleteFunc(slices.Clone(deferred), func(d model.HeadlessPending) bool {
		return !slices.ContainsFunc(asked, func(q []model.AskQuestion) bool { return reflect.DeepEqual(q, d.Questions) })
	})
	r.forgetContext()
	r.model.Compactions = was.Compactions
	r.acks[settingsRequest] = acked // answered once the session is loaded; closed at the child's end
	r.mu.Unlock()
	if !r.hasTranscript() { // a session file linked from elsewhere: its start would begin an empty one
		err = rewindError("Claude Code wouldn't find the copy beside " + file)
	} else if err = r.start(true); err == nil {
		select {
		case _, ok := <-acked:
			if ok {
				r.log("went back: session %s goes on as %s", old, sid)
				return nil
			}
			err = rewindError("Claude Code ended on the copy (bridge.log says how)")
		case <-r.clock.After(rewindWait):
			err = rewindError("Claude Code said nothing on the copy")
		}
	}
	r.log("could not go back (%s): session %s goes on", err, old)
	r.mu.Lock()
	c := r.child
	r.mu.Unlock()
	if c != nil {
		r.stopChild(c)
	}
	r.mu.Lock()
	r.resetLocked()
	delete(r.acks, settingsRequest)
	r.sessionID, r.deferred, r.model = old, deferred, was
	r.model.Status = "stopped"
	r.persist()
	r.mu.Unlock()
	os.Remove(copied)
	if again := r.start(true); again != nil {
		r.failed(again)
	}
	return err
}
