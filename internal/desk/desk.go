// Package desk is the Desks' files and the bridge's configuration: config.json, each Desk's own dir, its orchestrator's
// cwd and rules, as the bridge reads them (config.go), the app's Settings shows them (view.go) and saves them (edit.go,
// rules.go).
//
// A Desk's own dir is <data>/desks/<name>/ (data = $XDG_DATA_HOME or ~/.local/share, + herdr-yoicks: DataDir): all of
// one Desk is in it, its configuration too, so the dirs of desks/ are the Desks. One taken out in Settings is its dir
// moved to <data>/removed/<name>-<time>/ (remove); one deleted by hand is gone as well.
//
//	desks/<name>/           0700
//	├── desk.json           0600: its label, schedules, repos…: what its entry of config.json's orchestrators was, but
//	│                       its name (the dir's) and its env
//	├── env.json            0600: its env ({"CLAUDE_CONFIG_DIR": "~/.config/claude/work", "GH_TOKEN": "…"})
//	├── state/              0700, each file 0600: its session (session.json), its child's MCP config (mcp.json), its
//	│                       to-dos (todos.json: internal/todo) and its schedules' runs (schedules.json)
//	├── backups/            desk.json/, env.json/ and local.md/: each before a save from the app
//	└── orchestrator/       0700: its orchestrator's cwd (orchestrator.go): CLAUDE.md, rules.md, local.md, .claude/
//
// config.json keeps what is no Desk's, and desk_order, the Desks' order (one it doesn't name comes after, by name).
// What reads a config sees the Desks as config.json's orchestrators were (WithDesks): ConfigFrom, the schedules and the
// app's view read them as before, and a save from the app splits them back (edit.go).
package desk

import (
	"errors"
	"fmt"
	"io/fs"
	"log"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"time"

	"github.com/y011d4/herdr-yoicks/internal/account"
	"github.com/y011d4/herdr-yoicks/internal/fsx"
	"github.com/y011d4/herdr-yoicks/internal/model"
	"github.com/y011d4/herdr-yoicks/internal/schedule"
)

// Logf is where the package's log lines go: never a value of a Desk's env, nor a file's text (workers read the log).
var Logf = log.Printf

// In is d with its dirs in data: its Desk and its orchestrator's cwd.
func (d OrchestratorDef) In(data string) OrchestratorDef {
	d.Desk = filepath.Join(data, "desks", d.Name)
	d.Dir = filepath.Join(d.Desk, "orchestrator")
	return d
}

// StateFile is one of the files yoicks keeps for d, in its Desk's state/.
func (d OrchestratorDef) StateFile(name string) string { return filepath.Join(d.Desk, "state", name) }

// diskDesk is one Desk as its dir has it.
type diskDesk struct {
	name            string
	desk, env       map[string]any // desk.json's object and env.json's (nil: none, or one that can't be read)
	deskRev, envRev string         // their revs ("" = none, or one the app can't save over)
	problem         string         // why the app can't save over them ("" = it can)
	broken          string         // why the Desk can't run: a file that can't be read or isn't a JSON object ("" = it can)
}

// unreadable stands for a Desk's env in withDesks' entries while its files can't be read: parseOrchestrators gives its
// def the reason (OrchestratorDef.Problem), so its Start is refused, never run on the default account.
type unreadable string

// readDesks is data's Desks: each dir of desks/ under a usable name (nameRE) holding a desk.json (a dir without one is
// no Desk: one being made, or left over), in order (config.json's desk_order), the rest after it by name. Its files are
// read through a link, as config.json's are.
func readDesks(data string, order []string) []diskDesk {
	if data == "" { // a Config with no data dir (a test's): no Desk of any disk
		return nil
	}
	root := filepath.Join(data, "desks")
	entries, _ := os.ReadDir(root)
	var out []diskDesk
	for _, e := range entries {
		dir := filepath.Join(root, e.Name())
		if info, err := os.Stat(dir); err != nil || !info.IsDir() || !nameRE.MatchString(e.Name()) {
			continue
		}
		if _, err := os.Lstat(filepath.Join(dir, "desk.json")); err != nil {
			continue
		}
		d := diskDesk{name: e.Name()}
		var deskWhy, envWhy string
		var deskOK, envOK bool
		d.desk, d.deskRev, deskWhy, deskOK = diskJSON(filepath.Join(dir, "desk.json"), d.name+"'s desk.json", "it won't start")
		d.env, d.envRev, envWhy, envOK = diskJSON(filepath.Join(dir, "env.json"), d.name+"'s env.json", "it won't start")
		d.problem = model.FirstNonEmpty(deskWhy, envWhy)
		if !deskOK || !envOK {
			d.broken = d.problem
		}
		out = append(out, d)
	}
	at := func(name string) int {
		if i := slices.Index(order, name); i >= 0 {
			return i
		}
		return len(order)
	}
	slices.SortStableFunc(out, func(a, b diskDesk) int { return at(a.name) - at(b.name) })
	return out
}

// deskOrder is config.json's desk_order: the Desks' names in their order.
func deskOrder(file map[string]any) []string {
	list, _ := file["desk_order"].([]any)
	var out []string
	for _, v := range list {
		if s, ok := v.(string); ok {
			out = append(out, s)
		}
	}
	return out
}

// withDesks is file (config.json's object; nil for none) with desks as its orchestrators, an entry each, as config.json
// had them before the Desks: desk.json's keys, the dir's name, and env.json for its env. An orchestrators config.json
// has itself isn't read.
func withDesks(file map[string]any, desks []diskDesk) map[string]any {
	out := map[string]any{}
	maps.Copy(out, file)
	entries := []any{}
	for _, d := range desks {
		entry := map[string]any{}
		maps.Copy(entry, d.desk)
		entry["name"] = d.name
		env := map[string]any{}
		maps.Copy(env, d.env)
		entry["env"] = env
		if d.broken != "" {
			entry["env"] = unreadable(d.broken)
		}
		entries = append(entries, entry)
	}
	out["orchestrators"] = entries
	return out
}

// WithDesks is file (a config.json's object) with the Desks of the user's data dir as its orchestrators, in its
// desk_order.
func WithDesks(file map[string]any) map[string]any {
	return withDesks(file, readDesks(DataDir(account.Home()), deskOrder(file)))
}

// Schedules is each Desk's schedules in a config.json, by name (an entry as parseOrchestrators picks it: the first
// of each usable name).
func Schedules(file map[string]any) map[string][]schedule.Config {
	out := map[string][]schedule.Config{}
	entries, _ := file["orchestrators"].([]any)
	for _, e := range entries {
		entry, _ := e.(map[string]any)
		name, ok := nonEmpty(entry["name"])
		if _, seen := out[name]; !ok || !nameRE.MatchString(name) || seen {
			continue
		}
		if _, broken := entry["env"].(unreadable); broken { // its Desk's files can't be read: none runs, its records kept
			continue
		}
		list, _ := entry["schedules"].([]any)
		out[name] = schedule.Parse(list)
	}
	return out
}

// Prepare makes the bridge's default a Desk, at its start, when data has no Desk at all.
func Prepare(data string) error {
	if len(readDesks(data, nil)) > 0 {
		return nil
	}
	def := OrchestratorDef{Name: "default"}.In(data)
	err := os.MkdirAll(def.Desk, 0o700)
	if err == nil {
		err = fsx.WritePrivate(filepath.Join(def.Desk, "desk.json"), []byte("{}\n"))
	}
	if err != nil {
		return fmt.Errorf("could not make the default Desk in %s: %w", def.Desk, err)
	}
	return nil
}

// remove moves the dir of a Desk taken out to <data>/removed/<name>-<time>/, where it waits for the user to delete
// it (its to-dos, session, rules and env with it), or to move it back. A Desk with no dir has nothing to move ("").
func remove(def OrchestratorDef, now time.Time) (string, error) {
	if _, err := os.Lstat(def.Desk); errors.Is(err, fs.ErrNotExist) {
		return "", nil
	}
	dir := filepath.Join(filepath.Dir(filepath.Dir(def.Desk)), "removed")
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return "", err
	}
	to := filepath.Join(dir, def.Name+"-"+now.UTC().Format("20060102T150405.000Z"))
	return to, os.Rename(def.Desk, to)
}
