package desk

// Saving config.json from the app (PATCH /api/config): the keys its forms have, written into the
// file as it is, so that what they don't name stays where it was: other keys, an entry's other env
// variables, an entry the bridge ignores, and the order of everything. An env variable's value
// never leaves the bridge: the app names the ones it sets anew or takes out, and the rest stay.
// The file is replaced through fsx.SaveText.

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"maps"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/y011d4/herdr-yoicks/internal/account"
	"github.com/y011d4/herdr-yoicks/internal/fsx"
	"github.com/y011d4/herdr-yoicks/internal/model"
	"github.com/y011d4/herdr-yoicks/internal/schedule"
)

// ConfigEdit is PATCH /api/config's body: baseRev (the file the form read), then the keys it
// changes; one left out stays as it is.
type ConfigEdit struct {
	Canary *bool `json:"canary"`
	// where the connect QR points ("" = none: Tailscale is found by itself)
	PublicURL *string `json:"publicUrl"`
	// every Desk, in order: one not named is taken out of the file, a new name is added
	Orchestrators *[]DeskEdit `json:"orchestrators"`
	// changes to launch_profiles, by name: an argv sets (or replaces) one, null takes it out of the file (a built-in
	// one is then its own again); one not named stays
	LaunchProfiles map[string]*[]string `json:"launchProfiles"`
	// one Desk's schedules, all of them in order: one not in the list is taken out
	Schedules *SchedulesEdit `json:"schedules"`
}

type SchedulesEdit struct {
	Desk string            `json:"desk"`
	List []schedule.Fields `json:"list"`
	// the user's approval of commands a Desk set, by schedule: its id and its command's CommandHash, as GET /api/config's
	// `pending` gave it (the same command in another schedule waits on)
	Approve map[string]string `json:"approve"`
	// the Desk's own save (its schedule tool), never a request's: a command it sets or changes waits for the user's approval
	ByDesk bool `json:"-"`
}

type DeskEdit struct {
	Name            string `json:"name"`
	Label           string `json:"label"`
	ClaudeConfigDir string `json:"claudeConfigDir"` // "" = the default account
	CodexHome       string `json:"codexHome"`
	// changes to its other env variables: a value sets (or replaces) one, null takes one out; one not named stays
	// as it is, its value never having left the bridge
	Env map[string]*string `json:"env"`
	// its usual repositories, all of them in order ([] for none); left out, they stay as they are
	Repos *[]string `json:"repos"`
	// the context, in tokens, past which the bridge compacts its conversation itself (0: never; DefaultAutoCompact is the key's
	// absence); left out, it stays as it is
	AutoCompact *int `json:"autoCompact"`
	// its color, one of DeskColors ("" none); left out, it stays as it is
	Color *string `json:"color"`
}

const (
	maxDesks     = 20
	maxDeskLabel = 40
	maxDeskPath  = 400
	maxEnvName   = 64
	maxEnvValue  = 4096
	maxEnvEdits  = 50
	maxRepos     = 30
)

// publicURLError is why s can't be config's public_url ("" = it can; empty is "none"): the connect QR appends
// "/#token=…" to it and sends the token there, and Settings shows it as it is.
func publicURLError(s string) string {
	if s == "" {
		return ""
	}
	u, err := url.Parse(s)
	switch {
	case err != nil || len(s) > maxDeskPath || !printable(s) || strings.ContainsAny(s, " \\"):
		return "an http(s) address"
	case u.Scheme != "http" && u.Scheme != "https" || u.Host == "" || u.Hostname() == "":
		return "an http(s) address, as https://pc.example.ts.net"
	case u.User != nil:
		return "no user or password in it: Settings shows it as it is"
	case u.RawQuery != "" || u.ForceQuery || u.Fragment != "" || strings.Contains(s, "#"):
		return "no ? or # in it: the connect link adds /#token=… to it"
	}
	return ""
}

// envEditError is why a Desk's env change can't be saved ("" = it can). Taking a variable out is always allowed
// (that is how one the bridge refuses leaves the file); setting one follows what a start refuses (Refused) and
// what never reaches the child (the bridge's headlessEnv). Nothing else is refused (PATH, a proxy…): whoever has the
// token can already make the orchestrator or a worker run anything, so such a variable is no new power.
func envEditError(name string, value *string) string {
	switch {
	case !envNameRE.MatchString(name) || len(name) > maxEnvName:
		return fmt.Sprintf("a variable's name: letters, digits and _ (at most %d)", maxEnvName)
	case name == "CLAUDE_CONFIG_DIR" || name == "CODEX_HOME":
		return name + " has its own field"
	case value == nil:
		return ""
	case BillingVar(name):
		return name + ": a headless orchestrator never runs with billing or auth variables"
	case name == "HOME" || name == "XDG_CONFIG_HOME":
		return name + ": a headless orchestrator runs in the bridge's home (pick its account with CLAUDE_CONFIG_DIR)"
	case name == "TERM" || strings.HasPrefix(name, "HERDR_"):
		return name + " never reaches the orchestrator: the bridge sets its own"
	case *value == "":
		return name + ": a value (to remove the variable, take it out)"
	case len(*value) > maxEnvValue || !printable(*value):
		return fmt.Sprintf("%s: a value on one line, at most %d bytes", name, maxEnvValue)
	}
	return ""
}

const maxArgs = 64

// profileEditError is why a launch profile's change can't be saved ("" = it can). No program is refused: the token
// already reaches a shell (a pane's input), so what a profile runs is the user's to choose. What is checked keeps the
// entry one the bridge reads, under whatever name the file gives it (the app's form asks a word of a new one): argv[0]
// is herdr's agent kind, one word, and each argument a line of its own, not empty (a JSON null in the list decodes to
// an empty one, and the form makes none: what the app can't show, it refuses rather than drops).
func profileEditError(name string, argv *[]string) string {
	switch {
	case argv == nil: // taken out, whatever the file named it
		return ""
	case !printable(name):
		return "a profile's name: one line"
	case name == "__proto__" || name == "constructor" || name == "prototype": // ParseProfiles skips these
		return "a profile's name: " + strconv.Quote(name) + " is never read"
	case len(*argv) == 0 || len(*argv) > maxArgs:
		return fmt.Sprintf("%s: a command, at most %d arguments", name, maxArgs)
	case strings.ContainsFunc((*argv)[0], unicode.IsSpace):
		return name + ": its first argument is the program, one word (claude, codex…)"
	}
	for _, a := range *argv {
		if a == "" || len(a) > maxEnvValue || !printable(a) {
			return fmt.Sprintf("%s: each argument on one line, not empty, at most %d bytes", name, maxEnvValue)
		}
	}
	return ""
}

// printable is whether s has no control character (a path or a label never does).
func printable(s string) bool { return !strings.ContainsFunc(s, unicode.IsControl) }

// dirPath is whether p can be a directory's path in a Desk's entry: absolute, or from the home dir (~/).
func dirPath(p string) bool {
	return len(p) <= maxDeskPath && printable(p) && (strings.HasPrefix(p, "/") || strings.HasPrefix(p, "~/"))
}

// check is why the edit can't be saved ("" = it can): the same rules the bridge reads the file by,
// said instead of dropping the entry.
func (e ConfigEdit) check() string {
	if e.PublicURL != nil {
		if why := publicURLError(strings.TrimRight(model.JSTrim(*e.PublicURL), "/")); why != "" {
			return "publicUrl: " + why
		}
	}
	if len(e.LaunchProfiles) > maxEnvEdits {
		return fmt.Sprintf("launchProfiles: at most %d changes at a time", maxEnvEdits)
	}
	for _, name := range slices.Sorted(maps.Keys(e.LaunchProfiles)) {
		if why := profileEditError(name, e.LaunchProfiles[name]); why != "" {
			return "launchProfiles: " + why
		}
	}
	if e.Schedules != nil {
		if !nameRE.MatchString(e.Schedules.Desk) {
			return "schedules.desk: a Desk's name"
		}
		if e.Schedules.List == nil { // left out, or null: never a way to take every schedule out
			return "schedules.list: the Desk's schedules, all of them ([] for none)"
		}
		if len(e.Schedules.List) > schedule.MaxPerDesk {
			return fmt.Sprintf("schedules.list: at most %d schedules per Desk", schedule.MaxPerDesk)
		}
		if len(e.Schedules.Approve) > schedule.MaxPerDesk {
			return "schedules.approve: by id, the pending commands' hashes"
		}
		for _, h := range e.Schedules.Approve {
			if !hashRE.MatchString(h) {
				return "schedules.approve: by id, the pending commands' hashes"
			}
		}
		ids := map[string]bool{}
		for i, f := range e.Schedules.List {
			if why := f.Check(); why != "" {
				return fmt.Sprintf("schedules.list[%d].%s", i, why)
			}
			if ids[f.ID] {
				return fmt.Sprintf("schedules.list[%d].id: %s is there twice", i, f.ID)
			}
			ids[f.ID] = true
		}
	}
	if e.Orchestrators == nil {
		return ""
	}
	desks := *e.Orchestrators
	if len(desks) == 0 || len(desks) > maxDesks {
		return fmt.Sprintf("orchestrators: between 1 and %d Desks", maxDesks)
	}
	seen := map[string]bool{}
	for i, h := range desks {
		at := fmt.Sprintf("orchestrators[%d]", i)
		switch {
		case !nameRE.MatchString(h.Name) || len(h.Name) > 32:
			return at + ".name: letters, digits, - and _ (at most 32)"
		case seen[h.Name]:
			return at + ".name: " + h.Name + " is there twice"
		case utf8.RuneCountInString(h.Label) > maxDeskLabel || !printable(h.Label): // characters, as the form's field counts them
			return at + fmt.Sprintf(".label: at most %d characters, on one line", maxDeskLabel)
		}
		seen[h.Name] = true
		for _, p := range [][2]string{{"claudeConfigDir", h.ClaudeConfigDir}, {"codexHome", h.CodexHome}} {
			if path := p[1]; path != "" && !dirPath(path) {
				return at + "." + p[0] + ": a directory's path, starting with / or ~/"
			}
		}
		if h.Repos != nil && len(*h.Repos) > maxRepos {
			return at + fmt.Sprintf(".repos: at most %d", maxRepos)
		}
		if h.Repos != nil && slices.ContainsFunc(*h.Repos, func(p string) bool { return !dirPath(p) }) {
			return at + ".repos: each a directory's path, starting with / or ~/"
		}
		if h.AutoCompact != nil && !AutoCompactOK(float64(*h.AutoCompact)) {
			return at + fmt.Sprintf(".autoCompact: 0 (off), or at least %d tokens", MinAutoCompact)
		}
		if h.Color != nil && *h.Color != "" && !slices.Contains(DeskColors, *h.Color) {
			return at + ".color: one of " + strings.Join(DeskColors, ", ") + ", or none"
		}
		if len(h.Env) > maxEnvEdits {
			return at + fmt.Sprintf(".env: at most %d changes at a time", maxEnvEdits)
		}
		for _, name := range slices.Sorted(maps.Keys(h.Env)) {
			if why := envEditError(name, h.Env[name]); why != "" {
				return at + ".env: " + why
			}
		}
	}
	return ""
}

// apply writes the edit into config.json's object (top) and env.json's (envs) (home: the user's, for comparing paths).
func (e ConfigEdit) apply(top, envs *fsx.Object, home string) {
	if e.Canary != nil {
		if *e.Canary { // on is the key's absence: the script looks for `"canary": false`
			top.Del("canary")
		} else {
			top.Set("canary", false)
		}
	}
	if e.PublicURL != nil {
		if u := strings.TrimRight(model.JSTrim(*e.PublicURL), "/"); u == "" { // as the bridge reads it
			top.Del("public_url")
		} else {
			top.Set("public_url", u)
		}
	}
	if len(e.LaunchProfiles) > 0 {
		profiles := fsx.Object{}
		if raw, ok := top.Get("launch_profiles"); ok {
			if parsed, err := fsx.ParseObject(raw); err == nil { // not an object: the bridge reads none of it either
				profiles = parsed
			}
		}
		for _, name := range slices.Sorted(maps.Keys(e.LaunchProfiles)) { // a new one last, in the same order each time
			argv := e.LaunchProfiles[name]
			if argv == nil {
				profiles.Del(name)
				continue
			}
			entry := fsx.Object{}
			if raw, ok := profiles.Get(name); ok {
				if parsed, err := fsx.ParseObject(raw); err == nil { // its other keys (a "label") stay
					entry = parsed
				}
			}
			entry.Set("argv", *argv)
			profiles.Set(name, entry)
		}
		if len(profiles) == 0 {
			top.Del("launch_profiles")
		} else {
			top.Set("launch_profiles", profiles)
		}
	}
	if e.Orchestrators == nil {
		return
	}
	// the file's entries: the ones the bridge reads, by name, and the rest (what it ignores: not an
	// object, no usable name, a name used before), which stay after them as they are
	var raws []json.RawMessage
	if raw, ok := top.Get("orchestrators"); ok {
		json.Unmarshal(raw, &raws) // not an array: the bridge reads none either
	}
	byName, ignored := map[string]fsx.Object{}, []json.RawMessage{}
	for _, raw := range raws {
		obj, err := fsx.ParseObject(raw)
		var name string
		if nameRaw, ok := obj.Get("name"); err == nil && ok {
			json.Unmarshal(nameRaw, &name)
		}
		if _, dup := byName[name]; err != nil || !nameRE.MatchString(name) || dup {
			ignored = append(ignored, raw)
			continue
		}
		byName[name] = obj
	}
	entries := []any{}
	for _, h := range *e.Orchestrators {
		obj, known := byName[h.Name]
		if !known {
			obj = fsx.Object{}
			obj.Set("name", h.Name)
		}
		if label := model.JSTrim(h.Label); label == "" {
			obj.Del("label")
		} else if old, _ := obj.Get("label"); string(old) != string(must(model.MarshalRaw(label))) {
			obj.Set("label", label)
		}
		env := fsx.Object{}
		if raw, ok := envs.Get(h.Name); ok {
			if parsed, err := fsx.ParseObject(raw); err == nil { // not an object: the bridge reads none of it either
				env = parsed
			}
		}
		// in this order: two new ones are written the same way each time
		for _, p := range [][2]string{{"CLAUDE_CONFIG_DIR", h.ClaudeConfigDir}, {"CODEX_HOME", h.CodexHome}} {
			key, path := p[0], p[1]
			var old string
			if raw, ok := env.Get(key); ok {
				json.Unmarshal(raw, &old)
			}
			switch {
			case path == "":
				env.Del(key)
			case expandHome(path, home) != expandHome(old, home): // the same directory stays as it was written
				env.Set(key, path)
			}
		}
		for _, name := range slices.Sorted(maps.Keys(h.Env)) { // a new one after what is there, in the same order each time
			if value := h.Env[name]; value == nil {
				env.Del(name)
			} else {
				env.Set(name, *value)
			}
		}
		if len(env) == 0 {
			envs.Del(h.Name)
		} else {
			envs.Set(h.Name, env)
		}
		switch {
		case h.Repos == nil: // as they are
		case len(*h.Repos) == 0:
			obj.Del("repos")
		default: // one already naming the same directory stays as written (the app shows them absolute)
			var old []string
			if raw, ok := obj.Get("repos"); ok {
				json.Unmarshal(raw, &old) // what isn't a string: skipped
			}
			same := func(a, b string) bool {
				return filepath.Clean(expandHome(a, home)) == filepath.Clean(expandHome(b, home))
			}
			repos := slices.Clone(*h.Repos)
			for i, p := range repos {
				if j := slices.IndexFunc(old, func(q string) bool { return q != "" && same(p, q) }); j >= 0 {
					repos[i] = old[j]
				}
			}
			obj.Set("repos", repos)
		}
		var was float64 = DefaultAutoCompact // as the bridge reads it now
		if raw, ok := obj.Get("auto_compact"); ok {
			json.Unmarshal(raw, &was) // not a number: the default
		}
		if !AutoCompactOK(was) {
			was = DefaultAutoCompact
		}
		switch {
		case h.AutoCompact == nil || float64(*h.AutoCompact) == was: // as it is, however it is written
		case *h.AutoCompact == DefaultAutoCompact:
			obj.Del("auto_compact")
		default:
			obj.Set("auto_compact", *h.AutoCompact)
		}
		switch {
		case h.Color == nil: // as it is
		case *h.Color == "":
			obj.Del("color")
		default:
			obj.Set("color", *h.Color)
		}
		entries = append(entries, obj)
	}
	for _, raw := range ignored {
		entries = append(entries, raw)
	}
	top.Set("orchestrators", entries)
	for name := range byName { // a Desk taken out takes its env along, as its entry's did
		if !slices.ContainsFunc(*e.Orchestrators, func(h DeskEdit) bool { return h.Name == name }) {
			envs.Del(name)
		}
	}
}

func must[T any](v T, _ error) T { return v }

// apply writes a Desk's schedules into the file's object, each where the file has it by id, with
// what the app doesn't set left as written; what it did, by id, for the log and the PC (never a command
// or a prompt: workers read the log), or why it can't (the Desk isn't in the file).
func (se SchedulesEdit) apply(top *fsx.Object) (note, problem string) {
	var raws []json.RawMessage
	if raw, ok := top.Get("orchestrators"); ok {
		json.Unmarshal(raw, &raws)
	}
	at, usable := -1, false
	var entry fsx.Object
	for i, raw := range raws { // as parseOrchestrators picks an entry: the first of a usable name
		obj, err := fsx.ParseObject(raw)
		var name string
		if nameRaw, ok := obj.Get("name"); err == nil && ok {
			json.Unmarshal(nameRaw, &name)
		}
		if err != nil || !nameRE.MatchString(name) {
			continue
		}
		usable = true
		if name == se.Desk && at < 0 {
			at, entry = i, obj
		}
	}
	if at < 0 {
		if usable || se.Desk != "default" { // with no Desk in the file, the bridge's is default: its entry is made
			return "", se.Desk + " isn't a Desk (no desk.json in desks/" + se.Desk + ")"
		}
		entry = fsx.Object{}
		entry.Set("name", "default")
		raws = append(raws, nil)
		at = len(raws) - 1
	}
	old, was := map[string]fsx.Object{}, []string{}
	if raw, ok := entry.Get("schedules"); ok {
		var list []json.RawMessage
		json.Unmarshal(raw, &list)
		for _, raw := range list {
			obj, err := fsx.ParseObject(raw)
			var id string
			if idRaw, ok := obj.Get("id"); err == nil && ok && json.Unmarshal(idRaw, &id) == nil && old[id] == nil {
				old[id] = obj
				was = append(was, id)
			}
		}
	}
	list, ids, approved := []any{}, []string{}, map[string]bool{}
	for _, f := range se.List {
		obj, known := old[f.ID]
		var wasCommand string
		if raw, ok := obj.Get("command"); ok {
			json.Unmarshal(raw, &wasCommand)
		}
		wasCommand = strings.TrimSpace(wasCommand) // as the bridge reads it
		mark, marked := obj.Get("pending")
		marked = marked && string(mark) != "null" // any other value holds it, as schedule.Parse reads it
		// kept: its command was the user's before a Desk changed it, so it stays theirs to remove while that waits
		var kept bool
		if raw, ok := obj.Get("approved_before"); ok {
			json.Unmarshal(raw, &kept)
		}
		pending := schedule.Pending(se.ByDesk, f.Command, wasCommand, marked, se.Approve[f.ID])
		if !known {
			obj = fsx.Object{}
			obj.Set("id", f.ID)
		}
		put := func(key string, keep bool, v any) {
			if keep {
				obj.Set(key, v)
			} else {
				obj.Del(key)
			}
		}
		put("label", f.Label != "", f.Label)
		put("enabled", !f.Enabled, false) // on is the key's absence
		put("at", f.At != "", f.At)
		put("every", f.Every != 0, f.Every)
		put("days", len(f.Days) > 0, f.Days)
		put("between", f.Between != nil, f.Between)
		put("tz", f.TZ != "", f.TZ)
		put("command", f.Command != "", f.Command)
		put("wake_on", f.WakeOn != "", f.WakeOn)
		obj.Set("prompt", f.Prompt)
		put("pending", pending != "", pending)
		put("approved_before", schedule.Kept(pending, wasCommand, marked, kept), true)
		id := f.ID
		switch {
		case f.Command != wasCommand && pending != "":
			id += " (its command set, waiting for the user's approval)"
		case f.Command != wasCommand && f.Command != "":
			id += " (its command set)" // said at the PC: the bridge runs it from the next minute
		case marked && pending == "" && f.Command != "":
			id += " (its command approved)"
			approved[f.ID] = true
		}
		list, ids = append(list, obj), append(ids, id)
	}
	said := se.Desk + "'s schedules: " + model.FirstNonEmpty(strings.Join(ids, ", "), "none")
	if gone := slices.DeleteFunc(was, func(id string) bool {
		return slices.ContainsFunc(se.List, func(f schedule.Fields) bool { return f.ID == id })
	}); len(gone) > 0 {
		said += "; removed " + strings.Join(gone, ", ") // said at the PC: a Desk's removal too
	}
	for id := range se.Approve { // what the user saw changed meanwhile, or another schedule: never approved in its place
		if !approved[id] {
			return "", "nothing waits for approval with that command now: read the schedules again"
		}
	}
	if len(list) == 0 {
		entry.Del("schedules")
	} else {
		entry.Set("schedules", list)
	}
	raws[at] = must(entry.MarshalJSON())
	top.Set("orchestrators", raws)
	return said, ""
}

// keys is what the edit changes, as config.json names it.
func (e ConfigEdit) keys() []string {
	var keys []string
	if e.Canary != nil {
		keys = append(keys, "canary")
	}
	if e.PublicURL != nil {
		keys = append(keys, "public_url")
	}
	if e.Orchestrators != nil {
		keys = append(keys, "orchestrators")
	}
	if len(e.LaunchProfiles) > 0 {
		keys = append(keys, "launch_profiles")
	}
	if e.Schedules != nil {
		keys = append(keys, "schedules")
	}
	return keys
}

// notes is what the edit does to the Desks' other env variables and to the launch profiles, by name: never a value
// (it goes into the log and the PC's notification).
func (e ConfigEdit) notes() []string {
	var notes []string
	if len(e.LaunchProfiles) > 0 {
		var parts []string
		for _, name := range slices.Sorted(maps.Keys(e.LaunchProfiles)) {
			shown := name
			if !printable(name) { // one the file has, taken out: the log and the notification get it quoted
				shown = strconv.Quote(name)
			}
			if e.LaunchProfiles[name] == nil {
				parts = append(parts, shown+" taken out")
			} else {
				parts = append(parts, shown+" set")
			}
		}
		notes = append(notes, "launch profiles: "+strings.Join(parts, ", "))
	}
	if e.Orchestrators == nil {
		return notes
	}
	for _, h := range *e.Orchestrators {
		var parts []string
		for _, name := range slices.Sorted(maps.Keys(h.Env)) {
			if h.Env[name] == nil {
				parts = append(parts, name+" taken out")
			} else {
				parts = append(parts, name+" set")
			}
		}
		if len(parts) > 0 {
			notes = append(notes, h.Name+"'s env: "+strings.Join(parts, ", "))
		}
	}
	return notes
}

// Save writes edit into config.json and the Desks' files of the bridge running on cfg, while they are still those of
// baseRev. what is what it saved for the log and the PC: the keys, and the env variables' and the profiles' names, never
// a value ("" = nothing changed: nothing written, rev the files' as read). runner is what the bridge has of a Desk: a
// runner from its start, and whether its orchestrator runs. A refusal is a *model.LifecycleError.
func Save(cfg Config, edit ConfigEdit, baseRev string, runner func(name string) (known, running bool)) (what, rev string, err error) {
	refuse := func(status int, code, message string) (string, string, error) {
		return "", "", &model.LifecycleError{Status: status, Code: code, Message: message}
	}
	if edit.Schedules != nil { // as the bridge reads a command (internal/schedule)
		for i := range edit.Schedules.List {
			edit.Schedules.List[i].Command = strings.TrimSpace(edit.Schedules.List[i].Command)
		}
	}
	if len(edit.keys()) == 0 {
		return refuse(400, "invalid_params", "nothing to change: canary, publicUrl, orchestrators, launchProfiles or schedules")
	}
	if why := edit.check(); why != "" {
		return refuse(400, "invalid_params", why)
	}
	if _, _, problem, _ := DiskConfig(cfg.File, cfg.DataDir); problem != "" {
		return refuse(409, "not_editable", problem)
	}
	content, rev, err := fsx.ReadText(cfg.File)
	if err != nil {
		return refuse(500, "error", "could not read config.json: "+err.Error())
	}
	top := fsx.Object{}
	if rev != "" {
		if top, err = fsx.ParseObject(content); err != nil {
			return refuse(409, "not_editable", "config.json isn't a JSON object: fix it at the PC")
		}
	}
	was := indented(top) // the file as a save writes it: only a change of its content is written (one written by hand stays)
	var parsed map[string]any
	json.Unmarshal(content, &parsed)
	desks, err := readDeskTexts(cfg.DataDir, deskOrder(parsed))
	if err != nil {
		return refuse(409, "not_editable", err.Error())
	}
	if revOf(rev, desks.disk()) != baseRev {
		return refuse(409, "conflict", "config.json or a Desk's files changed on disk since they were read")
	}
	// the Desks as config.json had its orchestrators before them (apply edits them so): an entry each, desk.json's keys under the
	// dir's name, and their env by name, env.json's; split back below
	entries, envs := []any{}, fsx.Object{}
	for _, d := range desks {
		entry := fsx.Object{}
		entry.Set("name", d.name)
		for _, m := range d.deskObj {
			if m.Key != "name" {
				entry.SetRaw(m.Key, m.Value)
			}
		}
		entries = append(entries, entry)
		if d.envObj != nil {
			envs.Set(d.name, d.envObj)
		}
	}
	top.Set("orchestrators", entries)
	// the Desks this save takes out (not one deleted by hand): one that runs would run on until the restart, then be
	// gone unstopped; one stopped goes to removed/ below
	takesOut := func(name string) bool {
		return edit.Orchestrators != nil && slices.ContainsFunc(desks, func(d deskText) bool { return d.name == name }) &&
			!slices.ContainsFunc(*edit.Orchestrators, func(e DeskEdit) bool { return e.Name == name })
	}
	for _, d := range cfg.Orchestrators {
		if _, running := runner(d.Name); running && takesOut(d.Name) {
			return refuse(409, "running", d.Name+" is running: stop it before taking it out")
		}
	}
	home := account.Home()
	edit.apply(&top, &envs, home)
	var scheduleNote string
	if edit.Schedules != nil {
		var problem string
		if scheduleNote, problem = edit.Schedules.apply(&top); problem != "" {
			return refuse(409, "not_found", problem)
		}
	}
	outs := splitDesks(&top, envs, desks)
	// desk_order only when their order changes (not when config.json just has none: they were in name order)
	if names := deskNames(outs); edit.Orchestrators != nil && !slices.Equal(names, desks.names()) {
		top.Set("desk_order", names)
	}
	out := indented(top)
	configSame := bytes.Equal(out, was)
	same := configSame && !slices.ContainsFunc(desks, func(d deskText) bool { return takesOut(d.name) }) &&
		!slices.ContainsFunc(outs, func(o deskOut) bool { return !o.deskSame || !o.envSame })
	if same { // a Save with nothing changed: nothing to write, log or tell
		return "", revOf(rev, desks.disk()), nil
	}
	if cfg.DataDir == "" && slices.ContainsFunc(outs, func(o deskOut) bool { return !o.deskSame || !o.envSame }) {
		return refuse(500, "error", "the bridge has no data dir for its Desks")
	}
	// a Desk taken out since the bridge's start, added again: its runner still holds its session, to-dos and env, which
	// would come back into the new dir
	for _, o := range outs {
		if !o.new {
			continue
		}
		if known, _ := runner(o.name); known {
			return refuse(409, "restart_first", o.name+" was taken out since the bridge started: restart it before adding "+o.name+" again")
		}
		// a dir there that is no Desk (no desk.json) is the user's, never taken over: said before anything moves
		dir := filepath.Join(cfg.DataDir, "desks", o.name)
		if _, err := os.Lstat(dir); err == nil {
			return refuse(409, "exists", abbrevHome(dir, home)+" is there already, and isn't a Desk's: move it away at the PC")
		}
	}
	// the Desks this save takes out go first, so one that can't go (it started meanwhile, its dir can't be moved) stops
	// the save before anything is written: its desk.json there, it would stay a Desk
	now := time.Now()
	var notes []string
	for _, d := range desks {
		if !takesOut(d.name) {
			continue
		}
		def := OrchestratorDef{Name: d.name}.In(cfg.DataDir)
		if known, running := runner(d.name); known && running { // started since the look above
			return refuse(409, "running", d.name+" is running: stop it before taking it out")
		}
		to, err := remove(def, now)
		if err != nil {
			return refuse(500, "error", "could not move "+abbrevHome(def.Desk, home)+" to removed/: "+err.Error())
		}
		if to != "" { // in the log at once: a write after it may still fail the save
			Logf("[config] %s taken out from the web UI: its files moved to %s", d.name, abbrevHome(to, home))
			notes = append(notes, d.name+"'s files moved to "+abbrevHome(to, home))
		}
	}
	// each Desk's env.json, then its desk.json (a new one's in a dir of another name, renamed once both are there), then
	// config.json.
	// ponytail: a file changed on disk meanwhile is a 409 after the ones before it were written (the app shows them all
	// again, those changes made); a save of them all at once would need one file
	for _, o := range outs {
		if o.deskSame && o.envSame {
			continue
		}
		dir := filepath.Join(cfg.DataDir, "desks", o.name)
		at := dir
		if o.new { // made whole under a name no Desk has: a dir left by a write that failed would be no Desk's, refused
			// as "exists" from then on
			err := os.MkdirAll(filepath.Dir(dir), 0o700)
			if err == nil {
				at, err = os.MkdirTemp(filepath.Dir(dir), "."+o.name+"-") // 0700
			}
			if err != nil {
				return refuse(500, "error", "could not make "+dir+": "+err.Error())
			}
			defer os.RemoveAll(at) // gone already once renamed
		}
		if !o.envSame {
			_, err := fsx.SaveText(filepath.Join(at, "env.json"), filepath.Join(at, "backups", "env.json"), o.envRev, o.env, now)
			if err != nil {
				return "", "", saveError(o.name+"'s env.json", err)
			}
		}
		if !o.deskSame {
			_, err := fsx.SaveText(filepath.Join(at, "desk.json"), filepath.Join(at, "backups", "desk.json"), o.deskRev, o.desk, now)
			if err != nil {
				return "", "", saveError(o.name+"'s desk.json", err)
			}
		}
		if !o.new {
			continue
		}
		// one there that is no Desk (no desk.json) is the user's, never taken over (ponytail: but an empty one made since the
		// look above, which rename replaces; renameat2's RENAME_NOREPLACE would refuse it, on Linux only)
		if err := os.Rename(at, dir); errors.Is(err, fs.ErrExist) {
			return refuse(409, "exists", abbrevHome(dir, home)+" is there already, and isn't a Desk's: move it away at the PC")
		} else if err != nil {
			return refuse(500, "error", "could not make "+dir+": "+err.Error())
		}
	}
	if !configSame {
		if rev == "" { // the first file: its directory may not be there yet (a bridge run by hand)
			if err := os.MkdirAll(filepath.Dir(cfg.File), 0o700); err != nil {
				return refuse(500, "error", "could not make the config dir: "+err.Error())
			}
		}
		if _, err := fsx.SaveText(cfg.File, filepath.Join(cfg.StateDir, "backups", "config.json"), rev, out, now); err != nil {
			return "", "", saveError("config.json", err)
		}
	}
	what = strings.Join(edit.keys(), ", ")
	notes = append(edit.notes(), notes...)
	if scheduleNote != "" {
		notes = append(notes, scheduleNote)
	}
	if len(notes) > 0 {
		what += " (" + strings.Join(notes, "; ") + ")"
	}
	return what, "", nil
}

// deskText is a Desk's two files as a save edits them: their text and rev (fsx.ReadText's), and their objects (envObj nil:
// no env.json).
type deskText struct {
	name              string
	deskText, envText []byte
	deskRev, envRev   string
	deskObj, envObj   fsx.Object
}

type deskTexts []deskText

// disk is them as revOf takes them.
func (ds deskTexts) disk() []diskDesk {
	var out []diskDesk
	for _, d := range ds {
		out = append(out, diskDesk{name: d.name, deskRev: d.deskRev, envRev: d.envRev})
	}
	return out
}

// names is their names, in the order they were read.
func (ds deskTexts) names() []string {
	names := []string{}
	for _, d := range ds {
		names = append(names, d.name)
	}
	return names
}

// readDeskTexts reads data's Desks (readDesks) for a save: only regular files that are JSON objects (DiskConfig said
// so before; read again here, an error says what changed meanwhile).
func readDeskTexts(data string, order []string) (deskTexts, error) {
	var out deskTexts
	for _, d := range readDesks(data, order) {
		t := deskText{name: d.name}
		dir := filepath.Join(data, "desks", d.name)
		var err error
		if t.deskText, t.deskRev, err = fsx.ReadText(filepath.Join(dir, "desk.json")); err == nil {
			t.deskObj, err = fsx.ParseObject(t.deskText)
		}
		if err != nil {
			return nil, fmt.Errorf("%s's desk.json can't be edited from the app (%s): fix it at the PC", d.name, err)
		}
		if t.envText, t.envRev, err = fsx.ReadText(filepath.Join(dir, "env.json")); err == nil && t.envRev != "" {
			t.envObj, err = fsx.ParseObject(t.envText)
		}
		if err != nil {
			return nil, fmt.Errorf("%s's env.json can't be edited from the app (%s): fix it at the PC", d.name, err)
		}
		out = append(out, t)
	}
	return out, nil
}

// deskOut is a Desk's two files as a save would write them (env nil: no env.json), and whether each is as it was.
type deskOut struct {
	name              string
	desk, env         []byte
	deskRev, envRev   string // what is there now ("" = none)
	new               bool   // no dir of its yet
	deskSame, envSame bool
}

// splitDesks takes the edited orchestrators out of top: each entry is its Desk's desk.json (but its name), its env in
// envs its env.json. An env.json taken empty is written {} (a save never deletes a file); none, there being none, stays
// none.
func splitDesks(top *fsx.Object, envs fsx.Object, was deskTexts) []deskOut {
	var raws []json.RawMessage
	if raw, ok := top.Get("orchestrators"); ok {
		json.Unmarshal(raw, &raws)
	}
	top.Del("orchestrators")
	var outs []deskOut
	for _, raw := range raws {
		obj, err := fsx.ParseObject(raw)
		var name string
		if n, ok := obj.Get("name"); err == nil && ok {
			json.Unmarshal(n, &name)
		}
		if err != nil || !nameRE.MatchString(name) || slices.ContainsFunc(outs, func(o deskOut) bool { return o.name == name }) {
			continue // the app names usable ones only
		}
		obj.Del("name")
		o := deskOut{name: name, desk: indented(obj), new: true}
		if e, ok := envs.Get(name); ok {
			if eo, err := fsx.ParseObject(e); err == nil {
				o.env = indented(eo)
			}
		}
		if at := slices.IndexFunc(was, func(d deskText) bool { return d.name == name }); at >= 0 {
			d := was[at]
			o.new, o.deskRev, o.envRev = false, d.deskRev, d.envRev
			if o.env == nil && d.envRev != "" {
				o.env = []byte("{}\n")
			}
			var wasEnv []byte // none
			if d.envRev != "" {
				wasEnv = indented(d.envObj)
			}
			// as a save writes them: only a change of their content is one (a file written by hand stays as it is)
			o.deskSame, o.envSame = bytes.Equal(o.desk, indented(d.deskObj)), bytes.Equal(o.env, wasEnv)
		} else {
			o.envSame = o.env == nil
		}
		outs = append(outs, o)
	}
	return outs
}

func deskNames(outs []deskOut) []string {
	names := []string{}
	for _, o := range outs {
		names = append(names, o.name)
	}
	return names
}

// indented is obj as config.json and env.json are written: two spaces, a final newline.
func indented(obj fsx.Object) []byte {
	var out bytes.Buffer
	raw, _ := obj.MarshalJSON()
	json.Indent(&out, raw, "", "  ") // its own output: valid JSON
	out.WriteByte('\n')
	return out.Bytes()
}

// saveError is why a save of name (config.json, env.json) failed.
func saveError(name string, err error) error {
	switch {
	case errors.Is(err, fsx.ErrChanged):
		return &model.LifecycleError{Status: 409, Code: "conflict", Message: name + " changed on disk since it was read"}
	case errors.Is(err, fsx.ErrNotRegular):
		return &model.LifecycleError{Status: 409, Code: "not_editable", Message: name + " isn't a regular file (a symlink?): edit it where it lives"}
	}
	return &model.LifecycleError{Status: 500, Code: "error", Message: "could not save " + name + ": " + err.Error()}
}
