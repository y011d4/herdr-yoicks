package question

// The answer typed into the dialog: each key sent only once a screen read shows what it is for, and the next decided
// only once the screen has moved on. It never sends a key blind: a screen that isn't what the answer expects (the PC
// answered first, another question came) stops it with an *Error.

import (
	"errors"
	"slices"
	"time"

	"github.com/y011d4/herdr-yoicks/internal/model"
)

const (
	maxKeys = 60
	maxTime = 15 * time.Second
	textMax = 1000 // a text or notes typed into the dialog, in characters
)

const (
	Respond = 2 * time.Second       // how long the screen may take to show a key
	Poll    = 50 * time.Millisecond // a read while it hasn't
	Steady  = 30 * time.Millisecond // a changed screen is read again after this: the same, it is drawn
)

// Clock is the time Drive runs on (the bridge's; tests give it one they move on).
type Clock interface {
	Now() time.Time
	After(d time.Duration) <-chan time.Time
}

// Open is the last AskUserQuestion of a transcript's items while no tool_result answers it; nil for none.
func Open(items []model.TimelineItem) *model.TimelineItem {
	var open *model.TimelineItem
	for i := range items {
		switch it := &items[i]; {
		case it.Kind == "tool_use" && it.Name == "AskUserQuestion":
			open = it
		case it.Kind == "tool_result" && open != nil && it.ForID != nil && *it.ForID == open.ID:
			open = nil
		}
	}
	if open == nil || open.ID == "" || len(open.Ask) == 0 {
		return nil
	}
	return open
}

// CheckAnswers checks each answer against its question and makes its text and notes one line (the dialog's field
// takes Enter as done), with no control character (a paste's end marker among them).
func CheckAnswers(qs []model.AskQuestion, as []Answer) error {
	if len(as) != len(qs) {
		return errors.New("answers: one per question, in order")
	}
	for i, q := range qs {
		a := &as[i]
		a.Text, a.Notes = model.OneLine(a.Text), model.OneLine(a.Notes)
		if len([]rune(a.Text)) > textMax || len([]rune(a.Notes)) > textMax {
			return errors.New("answers: a text or notes too long")
		}
		for j, p := range a.Pick {
			if !slices.ContainsFunc(q.Options, func(o model.AskOption) bool { return o.Label == p }) || slices.Index(a.Pick, p) != j {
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

// Drive types the answer into the dialog read() shows (or refuses its questions, chat), one key at a time
// (askNext's), each after a read that shows what it is for: never two on one screen. keys: how many went; step: the
// question it was at. as must have passed CheckAnswers against qs (chat takes none): askNext reads it by question.
func Drive(c Clock, read func() (string, error), send func(Key) error, qs []model.AskQuestion, as []Answer, chat bool) (keys, step int, err error) {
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
		case keys == maxKeys || c.Now().Sub(start) >= maxTime:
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
		if screen, err = settle(c, read, askRegion(screen)); err != nil {
			return keys, min(qi, len(qs)), err
		}
	}
}

// settle reads the screen until the dialog's part of it is no longer before, and the same on a second read Steady
// later (drawn, not half way): what the next key is decided on.
func settle(c Clock, read func() (string, error), before string) (string, error) {
	end := c.Now().Add(Respond)
	for {
		screen, err := read()
		if err != nil {
			return "", err
		}
		if now := askRegion(screen); now != before {
			<-c.After(Steady)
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
		<-c.After(Poll)
	}
}
