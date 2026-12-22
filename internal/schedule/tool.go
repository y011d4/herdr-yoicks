package schedule

// A Desk's own changes to its schedules, its schedule tool's (internal/app's headless_tools.go), pure. Beside Check's
// rules: an enabled schedule a Desk adds or edits runs at most hourly (DeskEvery: shorter ones only from Settings), a
// command it sets or changes waits for the user's approval (Pending), and it removes none whose command the user
// approved (it turns it off instead).

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"time"
	"unicode"

	"github.com/y011d4/herdr-yoicks/internal/model"
)

// DeskEvery is the fewest minutes between the runs of a schedule a Desk adds or edits.
const DeskEvery = 60

// CommandHash is what the user's approval of a command names: its sha256, in hex.
func CommandHash(command string) string {
	sum := sha256.Sum256([]byte(command))
	return hex.EncodeToString(sum[:])
}

// Pending is the mark a saved command gets in its desk.json ("" = none: it runs): the CommandHash of a command a Desk
// set that the user hasn't approved. was and marked: the command the file has, and whether it is marked; approved: the
// hash the user's approval names for this very schedule (the app's save; a Desk's never approves). A Desk's new or changed
// command is marked, one it leaves as it is keeps its mark or none; the user's own (new, or changed in Settings) never is.
func Pending(byDesk bool, command, was string, marked bool, approved string) string {
	h := CommandHash(command)
	switch {
	case command == "":
		return ""
	case command != was:
		if byDesk {
			return h
		}
		return ""
	case marked && (byDesk || approved != h):
		return h
	}
	return ""
}

// Kept is whether a schedule whose command waits for approval (pending: Pending's) stays the user's to remove (desk.json's
// `approved_before`): its command was theirs (approved, or written in Settings: one without a mark) before a Desk changed
// it, or it was kept already (kept). Nothing waits: none (its command runs as theirs, or there is none).
func Kept(pending, was string, marked, kept bool) bool {
	return pending != "" && (marked && kept || !marked && was != "")
}

// runs is whether c runs: on, without a problem, and its command not waiting for the user's approval.
func (c Config) runs() bool { return c.Enabled && c.Problem == "" && c.Pending == "" }

// Times is when a Desk's schedule runs, its name and its check, as its schedule tool takes them ("" or none: unchanged).
type Times struct {
	At      string   `json:"at,omitempty"`
	Every   int      `json:"every,omitempty"`
	Days    []string `json:"days,omitempty"`
	Between []string `json:"between,omitempty"`
	TZ      string   `json:"tz,omitempty"`
	Label   string   `json:"label,omitempty"`
	Command string   `json:"command,omitempty"`
}

// NewSchedule is a schedule a Desk adds.
type NewSchedule struct {
	ID     string `json:"id" jsonschema:"a-z, 0-9 and -"`
	Prompt string `json:"prompt" jsonschema:"what you are told then, in the user's words"`
	Times
}

// ScheduleEdit is a Desk's change to one of its schedules: only what it gives changes.
type ScheduleEdit struct {
	ID      string `json:"id"`
	Enabled *bool  `json:"enabled,omitempty" jsonschema:"false turns it off"`
	Prompt  string `json:"prompt,omitempty"`
	Times
}

// Change is the schedule tool's input: nothing, to read the list.
type Change struct {
	Add    []NewSchedule  `json:"add,omitempty"`
	Edit   []ScheduleEdit `json:"edit,omitempty"`
	Remove []string       `json:"remove,omitempty" jsonschema:"ids"`
}

// Empty is whether ch changes nothing (a read).
func (ch Change) Empty() bool { return len(ch.Add)+len(ch.Edit)+len(ch.Remove) == 0 }

// onto sets what t gives on f: at or every (the other then goes, and between with every), the rest one by one.
func (t Times) onto(f *Fields) {
	switch {
	case t.At != "" && t.Every != 0: // both: Check refuses it
		f.At, f.Every = t.At, t.Every
	case t.At != "":
		f.At, f.Every, f.Between = t.At, 0, nil
	case t.Every != 0:
		f.At, f.Every = "", t.Every
	}
	if t.Days != nil {
		f.Days = t.Days
	}
	if t.Between != nil {
		f.Between = t.Between
		if len(t.Between) == 0 {
			f.Between = nil
		}
	}
	if t.TZ != "" {
		f.TZ = t.TZ
	}
	if t.Label != "" {
		f.Label = t.Label
	}
	if t.Command != "" {
		f.Command = strings.TrimSpace(t.Command)
	}
}

// deskCheck is Check, a Desk's hourly limit on a schedule that is on, and a command it sets (was: the one before) readable
// as it runs.
func deskCheck(f Fields, was string) string {
	if why := f.Check(); why != "" {
		return why
	}
	if f.Command != was {
		for _, r := range f.Command {
			if !shown(r) {
				return fmt.Sprintf("command: %U: yours is printable ASCII, tabs and line breaks only, read by the user as it runs (they can write others in Settings)", r)
			}
		}
	}
	if f.Enabled && f.Every > 0 && f.Every < DeskEvery {
		return fmt.Sprintf("every: at least %d minutes (a shorter one only from Settings)", DeskEvery)
	}
	return ""
}

// shown is a rune the user reads as it runs in a command they approve, and that the app's editor sends back as it is (a
// textarea makes \r \n, JS's trim takes U+FEFF): printable ASCII, a tab or a line break. Nothing else, as any other
// script has what fakes sh's syntax (a quote, a # or a \ that sh reads as a letter, a blank where it reads a word: a
// command that looks commented out runs), or reorders what is shown (one written right to left, a bidi control).
func shown(r rune) bool { return r >= ' ' && r < unicode.MaxASCII || r == '\n' || r == '\t' }

// asNew is f as add takes it again.
func asNew(f Fields) NewSchedule {
	return NewSchedule{ID: f.ID, Prompt: f.Prompt, Times: Times{At: f.At, Every: f.Every, Days: f.Days, Between: f.Between, TZ: f.TZ, Label: f.Label, Command: f.Command}}
}

// Apply is ch made to a Desk's schedules (list: Parse's): the list to save, in order (an added one last), and the ones
// removed. Refused whole, saying why, when any part can't be done, or while one of the list doesn't run for a problem
// (saved back, it wouldn't be what its file says).
func (ch Change) Apply(list []Config) ([]Fields, []NewSchedule, error) {
	out, users := []Fields{}, map[string]bool{}
	for _, c := range list {
		if c.Problem != "" {
			return nil, nil, fmt.Errorf("%s doesn't run (%s): the user fixes it in Settings first", c.ID, c.Problem)
		}
		out, users[c.ID] = append(out, c.Fields), c.Command != "" && (c.Pending == "" || c.Kept)
	}
	find := func(id string) int { return slices.IndexFunc(out, func(f Fields) bool { return f.ID == id }) }
	for _, e := range ch.Edit {
		i := find(e.ID)
		if i < 0 {
			return nil, nil, fmt.Errorf("edit %s: no schedule with that id", e.ID)
		}
		f, was := out[i], out[i].Command
		if e.Enabled != nil {
			f.Enabled = *e.Enabled
		}
		if e.Prompt != "" {
			f.Prompt = e.Prompt
		}
		e.Times.onto(&f)
		if why := deskCheck(f, was); why != "" {
			return nil, nil, fmt.Errorf("edit %s: %s", e.ID, why)
		}
		out[i] = f
	}
	var removed []NewSchedule
	for _, id := range ch.Remove {
		i := find(id)
		switch {
		case i < 0:
			return nil, nil, fmt.Errorf("remove %s: no schedule with that id", id)
		case users[id]:
			return nil, nil, fmt.Errorf("remove %s: its check command is the user's (approved, or written in Settings); turn it off instead (enabled: false)", id)
		}
		removed = append(removed, asNew(out[i]))
		out = slices.Delete(out, i, i+1)
	}
	for _, n := range ch.Add {
		if find(n.ID) >= 0 {
			return nil, nil, fmt.Errorf("add %s: there is one with that id", n.ID)
		}
		f := Fields{ID: n.ID, Enabled: true, Days: []string{}, Prompt: n.Prompt}
		n.Times.onto(&f)
		if why := deskCheck(f, ""); why != "" {
			return nil, nil, fmt.Errorf("add %s: %s", n.ID, why)
		}
		out = append(out, f)
	}
	if len(out) > MaxPerDesk {
		return nil, nil, fmt.Errorf("at most %d schedules per Desk", MaxPerDesk)
	}
	return out, removed, nil
}

// Text is a Desk's schedules as its schedule tool answers (views: what each did, the State's; times in loc): a line
// each (on or off, when, its next run and last result, its check, its instruction's start), the ones removed as add
// takes them, and what to do of a check waiting for approval.
func Text(list []Config, views []model.ScheduleView, removed []NewSchedule, loc *time.Location) string {
	stamp := func(ms int64) string { return time.UnixMilli(ms).In(loc).Format("2006-01-02 15:04") }
	var lines []string
	waits := false
	for _, c := range list {
		parts := []string{"on"}
		if !c.Enabled {
			parts[0] = "off"
		}
		if c.Problem != "" {
			parts[0] = "doesn't run: " + c.Problem
		}
		when := "at " + c.At
		if c.At == "" {
			when = fmt.Sprintf("every %d min", c.Every)
		}
		if len(c.Between) == 2 {
			when += " " + c.Between[0] + "-" + c.Between[1]
		}
		if len(c.Days) > 0 {
			when += " on " + strings.Join(c.Days, ",")
		}
		if c.TZ != "" {
			when += " (" + c.TZ + ")"
		}
		parts = append(parts, when)
		var v model.ScheduleView
		if i := slices.IndexFunc(views, func(v model.ScheduleView) bool { return v.ID == c.ID }); i >= 0 {
			v = views[i]
		}
		if v.NextAt != nil {
			parts = append(parts, "next "+stamp(*v.NextAt))
		}
		switch {
		case v.Last != nil:
			parts = append(parts, fmt.Sprintf("last %s %s: %q", stamp(v.Last.At), map[bool]string{true: "ok", false: "failed"}[v.Last.OK], v.Last.Text))
		case c.Enabled:
			parts = append(parts, "not run yet")
		}
		switch {
		case c.Command == "":
			parts = append(parts, "no check")
		case c.Pending != "":
			parts, waits = append(parts, "check waiting for the user's approval"), true
		default:
			parts = append(parts, "check approved")
		}
		prompt := strings.Join(strings.Fields(c.Prompt), " ")
		if r := []rune(prompt); len(r) > 60 {
			prompt = string(r[:60]) + "…"
		}
		lines = append(lines, "- "+c.ID+": "+strings.Join(parts, ", ")+`, "`+prompt+`"`)
	}
	for _, n := range removed {
		b, _ := json.Marshal(n)
		lines = append(lines, "removed "+n.ID+", to add again: "+string(b))
	}
	if waits {
		lines = append(lines, "A check waiting for approval doesn't run: tell the user to approve it in Settings → the Desk's Schedules, and add a to-do item for it.")
	}
	if len(lines) == 0 {
		return "no schedules"
	}
	return strings.Join(lines, "\n")
}
