package bridge

// Saving config.json from the app (PATCH /api/config): the keys its forms have, written into the
// file as it is, so that what they don't name stays where it was: other keys, an entry's other env
// variables, an entry the bridge ignores, and the order of everything. An env variable's value
// never leaves the bridge: the app names the ones it sets anew or takes out, and the rest stay.
// The file is replaced through saveText (savefile.go).

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"maps"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

// jsonObject is a JSON object with its members in the order they were written.
type jsonObject []jsonMember

type jsonMember struct {
	Key   string
	Value json.RawMessage
}

// parseObject reads a JSON object (not null, not another value), keeping each member's value as
// written. A key written twice keeps its last value at its first place, as a JSON parser reads it.
func parseObject(raw []byte) (jsonObject, error) {
	dec := json.NewDecoder(bytes.NewReader(raw))
	if t, err := dec.Token(); err != nil {
		return nil, err
	} else if t != json.Delim('{') {
		return nil, errors.New("not a JSON object")
	}
	obj := jsonObject{}
	for dec.More() {
		t, err := dec.Token()
		if err != nil {
			return nil, err
		}
		var value json.RawMessage
		if err := dec.Decode(&value); err != nil {
			return nil, err
		}
		obj.setRaw(t.(string), value)
	}
	if _, err := dec.Token(); err != nil { // the closing brace
		return nil, err
	}
	if dec.More() {
		return nil, errors.New("more than one JSON value")
	}
	return obj, nil
}

func (o jsonObject) get(key string) (json.RawMessage, bool) {
	for _, m := range o {
		if m.Key == key {
			return m.Value, true
		}
	}
	return nil, false
}

func (o *jsonObject) setRaw(key string, value json.RawMessage) {
	for i := range *o {
		if (*o)[i].Key == key {
			(*o)[i].Value = value
			return
		}
	}
	*o = append(*o, jsonMember{key, value})
}

// set gives key the value v, where it stands or, new, at the end.
func (o *jsonObject) set(key string, v any) {
	raw, _ := marshalRaw(v)
	o.setRaw(key, raw)
}

func (o *jsonObject) del(key string) {
	*o = slices.DeleteFunc(*o, func(m jsonMember) bool { return m.Key == key })
}

func (o jsonObject) MarshalJSON() ([]byte, error) {
	var b bytes.Buffer
	b.WriteByte('{')
	for i, m := range o {
		if i > 0 {
			b.WriteByte(',')
		}
		key, _ := marshalRaw(m.Key)
		b.Write(key)
		b.WriteByte(':')
		b.Write(m.Value)
	}
	b.WriteByte('}')
	return b.Bytes(), nil
}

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
	Desk string           `json:"desk"`
	List []ScheduleFields `json:"list"`
	// the Desk as an app from before Homes were Desks names it (its open tab, until it reloads): read as Desk
	Home string `json:"home,omitempty"`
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
// "/?token=…" to it and sends the token there, and Settings shows it as it is.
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
		return "no ? or # in it: the connect link adds /?token=… to it"
	}
	return ""
}

// envEditError is why a Desk's env change can't be saved ("" = it can). Taking a variable out is always allowed
// (that is how one the bridge refuses leaves the file); setting one follows what a start refuses (refusedEnv) and
// what never reaches the child (headlessEnv). Nothing else is refused (PATH, a proxy…): whoever has the token can
// already make the orchestrator or a worker run anything, so such a variable is no new power.
func envEditError(name string, value *string) string {
	switch {
	case !envNameRE.MatchString(name) || len(name) > maxEnvName:
		return fmt.Sprintf("a variable's name: letters, digits and _ (at most %d)", maxEnvName)
	case name == "CLAUDE_CONFIG_DIR" || name == "CODEX_HOME":
		return name + " has its own field"
	case value == nil:
		return ""
	case isBillingVar(name):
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
	case name == "__proto__" || name == "constructor" || name == "prototype": // parseLaunchProfiles skips these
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
		if why := publicURLError(strings.TrimRight(jsTrim(*e.PublicURL), "/")); why != "" {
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
		if !orchestratorNameRE.MatchString(e.Schedules.Desk) {
			return "schedules.desk: a Desk's name"
		}
		if e.Schedules.List == nil { // left out, or null: never a way to take every schedule out
			return "schedules.list: the Desk's schedules, all of them ([] for none)"
		}
		if len(e.Schedules.List) > maxSchedules {
			return fmt.Sprintf("schedules.list: at most %d schedules per Desk", maxSchedules)
		}
		ids := map[string]bool{}
		for i, f := range e.Schedules.List {
			if _, why := f.check(); why != "" {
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
		case !orchestratorNameRE.MatchString(h.Name) || len(h.Name) > 32:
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

// apply writes the edit into config.json's object (top) and env.json's (envs), and says which Desks' env it
// moved out of config.json (home: the user's, for comparing paths). Every Desk's env goes into env.json: an edit
// of the Desks takes the env config.json still has for each (from before env.json) over, env.json's value
// winning a variable both have, as the bridge reads them (mergeEnvFile), so the move changes nothing it runs.
func (e ConfigEdit) apply(top, envs *jsonObject, home string) (moved []string) {
	if e.Canary != nil {
		if *e.Canary { // on is the key's absence: the script looks for `"canary": false`
			top.del("canary")
		} else {
			top.set("canary", false)
		}
	}
	if e.PublicURL != nil {
		if u := strings.TrimRight(jsTrim(*e.PublicURL), "/"); u == "" { // as the bridge reads it
			top.del("public_url")
		} else {
			top.set("public_url", u)
		}
	}
	if len(e.LaunchProfiles) > 0 {
		profiles := jsonObject{}
		if raw, ok := top.get("launch_profiles"); ok {
			if parsed, err := parseObject(raw); err == nil { // not an object: the bridge reads none of it either
				profiles = parsed
			}
		}
		for _, name := range slices.Sorted(maps.Keys(e.LaunchProfiles)) { // a new one last, in the same order each time
			argv := e.LaunchProfiles[name]
			if argv == nil {
				profiles.del(name)
				continue
			}
			entry := jsonObject{}
			if raw, ok := profiles.get(name); ok {
				if parsed, err := parseObject(raw); err == nil { // its other keys (a "label") stay
					entry = parsed
				}
			}
			entry.set("argv", *argv)
			profiles.set(name, entry)
		}
		if len(profiles) == 0 {
			top.del("launch_profiles")
		} else {
			top.set("launch_profiles", profiles)
		}
	}
	if e.Orchestrators == nil {
		return nil
	}
	// the file's entries: the ones the bridge reads, by name, and the rest (what it ignores: not an
	// object, no usable name, a name used before), which stay after them as they are
	var raws []json.RawMessage
	if raw, ok := top.get("orchestrators"); ok {
		json.Unmarshal(raw, &raws) // not an array: the bridge reads none either
	}
	byName, ignored := map[string]jsonObject{}, []json.RawMessage{}
	for _, raw := range raws {
		obj, err := parseObject(raw)
		var name string
		if nameRaw, ok := obj.get("name"); err == nil && ok {
			json.Unmarshal(nameRaw, &name)
		}
		if _, dup := byName[name]; err != nil || !orchestratorNameRE.MatchString(name) || dup {
			ignored = append(ignored, raw)
			continue
		}
		byName[name] = obj
	}
	entries := []any{}
	for _, h := range *e.Orchestrators {
		obj, known := byName[h.Name]
		if !known {
			obj = jsonObject{}
			obj.set("name", h.Name)
		}
		if label := jsTrim(h.Label); label == "" {
			obj.del("label")
		} else if old, _ := obj.get("label"); string(old) != string(must(marshalRaw(label))) {
			obj.set("label", label)
		}
		env := jsonObject{}
		if raw, ok := envs.get(h.Name); ok {
			if parsed, err := parseObject(raw); err == nil { // not an object: the bridge reads none of it either
				env = parsed
			}
		}
		if raw, ok := obj.get("env"); ok {
			if parsed, err := parseObject(raw); err == nil && len(parsed) > 0 {
				for _, m := range parsed {
					if _, there := env.get(m.Key); !there {
						env.setRaw(m.Key, m.Value)
					}
				}
				moved = append(moved, h.Name)
			}
			obj.del("env")
		}
		// in this order: two new ones are written the same way each time
		for _, p := range [][2]string{{"CLAUDE_CONFIG_DIR", h.ClaudeConfigDir}, {"CODEX_HOME", h.CodexHome}} {
			key, path := p[0], p[1]
			var old string
			if raw, ok := env.get(key); ok {
				json.Unmarshal(raw, &old)
			}
			switch {
			case path == "":
				env.del(key)
			case expandHome(path, home) != expandHome(old, home): // the same directory stays as it was written
				env.set(key, path)
			}
		}
		for _, name := range slices.Sorted(maps.Keys(h.Env)) { // a new one after what is there, in the same order each time
			if value := h.Env[name]; value == nil {
				env.del(name)
			} else {
				env.set(name, *value)
			}
		}
		if len(env) == 0 {
			envs.del(h.Name)
		} else {
			envs.set(h.Name, env)
		}
		switch {
		case h.Repos == nil: // as they are
		case len(*h.Repos) == 0:
			obj.del("repos")
		default: // one already naming the same directory stays as written (the app shows them absolute)
			var old []string
			if raw, ok := obj.get("repos"); ok {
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
			obj.set("repos", repos)
		}
		entries = append(entries, obj)
	}
	for _, raw := range ignored {
		entries = append(entries, raw)
	}
	top.set("orchestrators", entries)
	for name := range byName { // a Desk taken out takes its env along, as its entry's did
		if !slices.ContainsFunc(*e.Orchestrators, func(h DeskEdit) bool { return h.Name == name }) {
			envs.del(name)
		}
	}
	return moved
}

func must[T any](v T, _ error) T { return v }

// applySchedules writes a Desk's schedules into the file's object, each where the file has it by id, with
// what the app doesn't set left as written; what it did, by id, for the log and the PC (never a command
// or a prompt: workers read the log), or why it can't (the Desk isn't in the file).
func (se SchedulesEdit) apply(top *jsonObject) (note, problem string) {
	var raws []json.RawMessage
	if raw, ok := top.get("orchestrators"); ok {
		json.Unmarshal(raw, &raws)
	}
	at, usable := -1, false
	var entry jsonObject
	for i, raw := range raws { // as parseOrchestrators picks an entry: the first of a usable name
		obj, err := parseObject(raw)
		var name string
		if nameRaw, ok := obj.get("name"); err == nil && ok {
			json.Unmarshal(nameRaw, &name)
		}
		if err != nil || !orchestratorNameRE.MatchString(name) {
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
		entry = jsonObject{}
		entry.set("name", "default")
		raws = append(raws, nil)
		at = len(raws) - 1
	}
	old := map[string]jsonObject{}
	if raw, ok := entry.get("schedules"); ok {
		var list []json.RawMessage
		json.Unmarshal(raw, &list)
		for _, raw := range list {
			obj, err := parseObject(raw)
			var id string
			if idRaw, ok := obj.get("id"); err == nil && ok && json.Unmarshal(idRaw, &id) == nil && old[id] == nil {
				old[id] = obj
			}
		}
	}
	list, ids := []any{}, []string{}
	for _, f := range se.List {
		obj, known := old[f.ID]
		var wasCommand string
		if raw, ok := obj.get("command"); ok {
			json.Unmarshal(raw, &wasCommand)
		}
		if !known {
			obj = jsonObject{}
			obj.set("id", f.ID)
		}
		put := func(key string, keep bool, v any) {
			if keep {
				obj.set(key, v)
			} else {
				obj.del(key)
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
		obj.set("prompt", f.Prompt)
		id := f.ID
		if f.Command != strings.TrimSpace(wasCommand) && f.Command != "" {
			id += " (its command set)" // said at the PC: the bridge runs it from the next minute
		}
		list, ids = append(list, obj), append(ids, id)
	}
	if len(list) == 0 {
		entry.del("schedules")
	} else {
		entry.set("schedules", list)
	}
	raws[at] = must(entry.MarshalJSON())
	top.set("orchestrators", raws)
	return se.Desk + "'s schedules: " + firstNonEmpty(strings.Join(ids, ", "), "none"), ""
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

// configSaved is PATCH /api/config's answer.
type configSaved struct {
	Rev           string   `json:"rev"`
	RestartNeeded []string `json:"restartNeeded"`
}

// configBodyLimit is PATCH /api/config's: past bodyLimit, as a Desk's schedules alone, all of them each time, can be
// (10 of a 1000-character instruction, 4 bytes a character, and a 2000-byte command whose quotes JSON escapes: ~85 KB;
// three times that with every character written as \u escapes).
const configBodyLimit = 256 * 1024

// configPatch is PATCH /api/config {baseRev, canary?, publicUrl?, orchestrators?, launchProfiles?, schedules?}.
func (s *server) configPatch(w http.ResponseWriter, r *http.Request) {
	data := readBodyBytes(w, r, configBodyLimit)
	if data == nil {
		return
	}
	var body struct {
		BaseRev *string `json:"baseRev"`
		ConfigEdit
	}
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.DisallowUnknownFields() // a key the form doesn't have (host, port, notify_url…) is no edit
	if err := dec.Decode(&body); err != nil || body.BaseRev == nil {
		jsonError(w, http.StatusBadRequest, "invalid_params", "baseRev, and canary, publicUrl, orchestrators, launchProfiles or schedules (no other key can be set from the app)")
		return
	}
	edit := body.ConfigEdit
	if edit.Schedules != nil && edit.Schedules.Desk == "" {
		edit.Schedules.Desk, edit.Schedules.Home = edit.Schedules.Home, ""
	}
	if edit.Schedules != nil { // as the bridge reads a command (schedule.go)
		for i := range edit.Schedules.List {
			edit.Schedules.List[i].Command = strings.TrimSpace(edit.Schedules.List[i].Command)
		}
	}
	if len(edit.keys()) == 0 {
		jsonError(w, http.StatusBadRequest, "invalid_params", "nothing to change: canary, publicUrl, orchestrators, launchProfiles or schedules")
		return
	}
	if why := edit.check(); why != "" {
		jsonError(w, http.StatusBadRequest, "invalid_params", why)
		return
	}
	if _, _, problem, _ := diskConfig(s.cfg.File, s.cfg.DataDir); problem != "" {
		jsonError(w, http.StatusConflict, "not_editable", problem)
		return
	}
	content, rev, err := readText(s.cfg.File)
	if err != nil {
		jsonError(w, http.StatusInternalServerError, "error", "could not read config.json: "+err.Error())
		return
	}
	top := jsonObject{}
	if rev != "" {
		if top, err = parseObject(content); err != nil {
			jsonError(w, http.StatusConflict, "not_editable", "config.json isn't a JSON object: fix it at the PC")
			return
		}
	}
	var parsed map[string]any
	json.Unmarshal(content, &parsed)
	desks, err := readDeskTexts(s.cfg.DataDir, deskOrder(parsed))
	if err != nil {
		jsonError(w, http.StatusConflict, "not_editable", err.Error())
		return
	}
	if revOf(rev, desks.disk()) != *body.BaseRev {
		jsonError(w, http.StatusConflict, "conflict", "config.json or a Desk's files changed on disk since they were read")
		return
	}
	// the Desks as config.json had its orchestrators before them (apply edits them so): an entry each, desk.json's keys under the
	// dir's name, and their env by name, env.json's; split back below
	entries, envs := []any{}, jsonObject{}
	for _, d := range desks {
		entry := jsonObject{}
		entry.set("name", d.name)
		for _, m := range d.deskObj {
			if m.Key != "name" {
				entry.setRaw(m.Key, m.Value)
			}
		}
		entries = append(entries, entry)
		if d.envObj != nil {
			envs.set(d.name, d.envObj)
		}
	}
	top.set("orchestrators", entries)
	// the Desks this save takes out (not one deleted by hand): one that runs would run on until the restart, then be
	// gone unstopped; one stopped goes to removed/ below
	takesOut := func(name string) bool {
		return edit.Orchestrators != nil && slices.ContainsFunc(desks, func(d deskText) bool { return d.name == name }) &&
			!slices.ContainsFunc(*edit.Orchestrators, func(e DeskEdit) bool { return e.Name == name })
	}
	for _, d := range s.cfg.Orchestrators {
		if _, running := s.headless[d.Name].view(); running && takesOut(d.Name) {
			jsonError(w, http.StatusConflict, "running", d.Name+" is running: stop it before taking it out")
			return
		}
	}
	moved := edit.apply(&top, &envs, osHomedir())
	var scheduleNote string
	if edit.Schedules != nil {
		var problem string
		if scheduleNote, problem = edit.Schedules.apply(&top); problem != "" {
			jsonError(w, http.StatusConflict, "not_found", problem)
			return
		}
	}
	outs := splitDesks(&top, envs, desks)
	// desk_order only when their order changes (not when config.json just has none: they were in name order)
	if names := deskNames(outs); edit.Orchestrators != nil && !slices.Equal(names, desks.names()) {
		top.set("desk_order", names)
	}
	out := indented(top)
	configSame := bytes.Equal(out, content) || rev == "" && len(top) == 0
	same := configSame && !slices.ContainsFunc(desks, func(d deskText) bool { return takesOut(d.name) }) &&
		!slices.ContainsFunc(outs, func(o deskOut) bool { return !o.deskSame || !o.envSame })
	if same { // a Save with nothing changed: nothing to write, log or tell
		jsonOK(w, okWith(configSaved{Rev: revOf(rev, desks.disk()), RestartNeeded: s.checkConfig()}))
		return
	}
	if s.cfg.DataDir == "" && slices.ContainsFunc(outs, func(o deskOut) bool { return !o.deskSame || !o.envSame }) {
		jsonError(w, http.StatusInternalServerError, "error", "the bridge has no data dir for its Desks")
		return
	}
	// a Desk taken out since the bridge's start, added again: its runner still holds its session, to-dos and env, which
	// would come back into the new dir
	for _, o := range outs {
		if o.new && s.headless[o.name] != nil {
			jsonError(w, http.StatusConflict, "restart_first", o.name+" was taken out since the bridge started: restart it before adding "+o.name+" again")
			return
		}
		// a dir there that is no Desk (no desk.json) is the user's, never taken over: said before anything moves
		if dir := filepath.Join(s.cfg.DataDir, "desks", o.name); o.new {
			if _, err := os.Lstat(dir); err == nil {
				jsonError(w, http.StatusConflict, "exists", abbrevHome(dir, osHomedir())+" is there already, and isn't a Desk's: move it away at the PC")
				return
			}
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
		def := deskDef(OrchestratorDef{Name: d.name}, s.cfg.DataDir)
		if h := s.headless[d.name]; h != nil {
			if _, running := h.view(); running { // started since the look above
				jsonError(w, http.StatusConflict, "running", d.name+" is running: stop it before taking it out")
				return
			}
		}
		to, err := removeDesk(def, now)
		if err != nil {
			jsonError(w, http.StatusInternalServerError, "error", "could not move "+abbrevHome(def.Desk, osHomedir())+" to removed/: "+err.Error())
			return
		}
		if to != "" { // in the log at once: a write after it may still fail the save
			logf("[config] %s taken out from the web UI: its files moved to %s", d.name, abbrevHome(to, osHomedir()))
			notes = append(notes, d.name+"'s files moved to "+abbrevHome(to, osHomedir()))
		}
	}
	// each Desk's env.json, then its desk.json (a new one's dir is a Desk once that is there), then config.json.
	// ponytail: a file changed on disk meanwhile is a 409 after the ones before it were written (the app shows them all
	// again, those changes made); a save of them all at once would need one file
	for _, o := range outs {
		if o.deskSame && o.envSame {
			continue
		}
		dir := filepath.Join(s.cfg.DataDir, "desks", o.name)
		if o.new { // its dir: one there that is no Desk (no desk.json) is the user's, never taken over
			err := os.MkdirAll(filepath.Dir(dir), 0o700)
			if err == nil {
				err = os.Mkdir(dir, 0o700)
			}
			if errors.Is(err, fs.ErrExist) {
				jsonError(w, http.StatusConflict, "exists", abbrevHome(dir, osHomedir())+" is there already, and isn't a Desk's: move it away at the PC")
				return
			} else if err != nil {
				jsonError(w, http.StatusInternalServerError, "error", "could not make "+dir+": "+err.Error())
				return
			}
		}
		if !o.envSame {
			_, err := saveText(filepath.Join(dir, "env.json"), filepath.Join(dir, "backups", "env.json"), o.envRev, o.env, now)
			if saveFailed(w, o.name+"'s env.json", err) {
				return
			}
		}
		if !o.deskSame {
			_, err := saveText(filepath.Join(dir, "desk.json"), filepath.Join(dir, "backups", "desk.json"), o.deskRev, o.desk, now)
			if saveFailed(w, o.name+"'s desk.json", err) {
				return
			}
		}
	}
	if !configSame {
		if rev == "" { // the first file: its directory may not be there yet (a bridge run by hand)
			if err := os.MkdirAll(filepath.Dir(s.cfg.File), 0o700); err != nil {
				jsonError(w, http.StatusInternalServerError, "error", "could not make the config dir: "+err.Error())
				return
			}
		}
		_, err := saveText(s.cfg.File, filepath.Join(s.cfg.StateDir, "backups", "config.json"), rev, out, now)
		if saveFailed(w, "config.json", err) {
			return
		}
	}
	keys := strings.Join(edit.keys(), ", ")
	notes = append(edit.notes(), notes...)
	if len(moved) > 0 {
		notes = append(notes, "the env of "+strings.Join(moved, ", ")+" moved from desk.json to env.json")
	}
	if scheduleNote != "" {
		notes = append(notes, scheduleNote)
	}
	if len(notes) > 0 {
		keys += " (" + strings.Join(notes, "; ") + ")"
	}
	logf("[config] saved from the web UI: %s", keys) // the keys, the env variables' and the profiles' names, never a value
	stale := s.checkConfig()
	// said at the PC too: a change to what the bridge does, made from a phone (never for an e2e preview's Desks)
	if slices.ContainsFunc(s.cfg.Orchestrators, func(d OrchestratorDef) bool { return !strings.HasPrefix(d.Name, "wc-") }) {
		body := keys
		if len(stale) > 0 {
			body += " (takes effect when the bridge restarts)"
		}
		// where the next connect QR sends the token: the address itself, so a change nobody at the PC made is seen
		if edit.PublicURL != nil {
			if u := strings.TrimRight(jsTrim(*edit.PublicURL), "/"); u == "" {
				body += ". The connect QR no longer has a public URL"
			} else {
				body += ". The connect QR now points at " + u
			}
		}
		s.bg.Go(func() {
			s.rpc("notification.show", map[string]any{"title": "yoicks: settings changed from the app", "body": body, "sound": "none"})
		})
	}
	if edit.Schedules != nil { // a new check's baseline at once, and the State's next times
		s.lookSoon()
	}
	s.broadcastState()
	_, saved, _, _ := diskConfig(s.cfg.File, s.cfg.DataDir) // the files as written
	jsonOK(w, okWith(configSaved{Rev: saved, RestartNeeded: stale}))
}

// deskText is a Desk's two files as a save edits them: their text and rev (readText's), and their objects (envObj nil:
// no env.json).
type deskText struct {
	name              string
	deskText, envText []byte
	deskRev, envRev   string
	deskObj, envObj   jsonObject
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

// readDeskTexts reads data's Desks (readDesks) for a save: only regular files that are JSON objects (diskConfig said
// so before; read again here, an error says what changed meanwhile).
func readDeskTexts(data string, order []string) (deskTexts, error) {
	var out deskTexts
	for _, d := range readDesks(data, order) {
		t := deskText{name: d.name}
		dir := filepath.Join(data, "desks", d.name)
		var err error
		if t.deskText, t.deskRev, err = readText(filepath.Join(dir, "desk.json")); err == nil {
			t.deskObj, err = parseObject(t.deskText)
		}
		if err != nil {
			return nil, fmt.Errorf("%s's desk.json can't be edited from the app (%s): fix it at the PC", d.name, err)
		}
		if t.envText, t.envRev, err = readText(filepath.Join(dir, "env.json")); err == nil && t.envRev != "" {
			t.envObj, err = parseObject(t.envText)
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
func splitDesks(top *jsonObject, envs jsonObject, was deskTexts) []deskOut {
	var raws []json.RawMessage
	if raw, ok := top.get("orchestrators"); ok {
		json.Unmarshal(raw, &raws)
	}
	top.del("orchestrators")
	var outs []deskOut
	for _, raw := range raws {
		obj, err := parseObject(raw)
		var name string
		if n, ok := obj.get("name"); err == nil && ok {
			json.Unmarshal(n, &name)
		}
		if err != nil || !orchestratorNameRE.MatchString(name) || slices.ContainsFunc(outs, func(o deskOut) bool { return o.name == name }) {
			continue // the app names usable ones only
		}
		obj.del("name")
		o := deskOut{name: name, desk: indented(obj), new: true}
		if e, ok := envs.get(name); ok {
			if eo, err := parseObject(e); err == nil {
				o.env = indented(eo)
			}
		}
		if at := slices.IndexFunc(was, func(d deskText) bool { return d.name == name }); at >= 0 {
			d := was[at]
			o.new, o.deskRev, o.envRev = false, d.deskRev, d.envRev
			if o.env == nil && d.envRev != "" {
				o.env = []byte("{}\n")
			}
			o.deskSame, o.envSame = bytes.Equal(o.desk, d.deskText), bytes.Equal(o.env, d.envText)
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
func indented(obj jsonObject) []byte {
	var out bytes.Buffer
	raw, _ := obj.MarshalJSON()
	json.Indent(&out, raw, "", "  ") // its own output: valid JSON
	out.WriteByte('\n')
	return out.Bytes()
}

// saveFailed answers a save of name (config.json, env.json) that failed, and says whether it did.
func saveFailed(w http.ResponseWriter, name string, err error) bool {
	switch {
	case err == nil:
		return false
	case errors.Is(err, errChanged):
		jsonError(w, http.StatusConflict, "conflict", name+" changed on disk since it was read")
	case errors.Is(err, errNotRegular):
		jsonError(w, http.StatusConflict, "not_editable", name+" isn't a regular file (a symlink?): edit it where it lives")
	default:
		jsonError(w, http.StatusInternalServerError, "error", "could not save "+name+": "+err.Error())
	}
	return true
}
