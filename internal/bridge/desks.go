package bridge

// A Desk's own dir, <data>/desks/<name>/ (data = $XDG_DATA_HOME or ~/.local/share, + herdr-yoicks: dataDir): all of one
// Desk (a Desk, in the app's words) is in it, its configuration too, so the dirs of desks/ are the Desks. One taken out
// in Settings is its dir moved to <data>/removed/<name>-<time>/ (removeDesk); one deleted by hand is gone as well, its
// child stopped at the minute's look (stopGoneDesks).
//
//	desks/<name>/           0700
//	├── desk.json           0600: its label, schedules, repos…: what its entry of config.json's orchestrators was, but
//	│                       its name (the dir's) and its env
//	├── env.json            0600: its env ({"CLAUDE_CONFIG_DIR": "~/.config/claude/work", "GH_TOKEN": "…"})
//	├── state/              0700, each file 0600: its session (session.json: headless.go), its child's MCP config
//	│                       (mcp.json), its to-dos (todos.json: todo.go) and its schedules' runs (schedules.json)
//	├── backups/            desk.json/, env.json/ and local.md/: each before a save from the app
//	└── orchestrator/       its orchestrator's cwd (orchestrator.go): CLAUDE.md, rules.md, local.md, .claude/
//
// config.json keeps what is no Desk's, and desk_order, the Desks' order (one it doesn't name comes after, by name).
// What reads a config sees the Desks as config.json's orchestrators were (withDesks): configFrom, the schedules and the
// app's view read them as before, and a save from the app splits them back (configedit.go). prepareDesks moves what an
// older bridge kept elsewhere in, at the bridge's start.

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"syscall"
	"time"
)

// deskDef is def with its dirs in data: its Desk and its orchestrator's cwd.
func deskDef(def OrchestratorDef, data string) OrchestratorDef {
	def.Desk = filepath.Join(data, "desks", def.Name)
	def.Dir = filepath.Join(def.Desk, "orchestrator")
	return def
}

// stateFile is one of the files yoicks keeps for d, in its Desk's state/.
func (d OrchestratorDef) stateFile(name string) string { return filepath.Join(d.Desk, "state", name) }

// writeDeskFile writes one of a Desk's files (0600), making the dir it goes in (0700) only under one that is there: a
// Desk taken out meanwhile (moved to removed/, its runner left until the restart) is never made again by a write.
func writeDeskFile(path string, b []byte) error {
	if !filepath.IsAbs(path) { // a def with no Desk (a test's): never a file in the cwd
		return errors.New("no Desk dir for " + path)
	}
	if err := mkdirIn(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	return writeFile0600(path, b)
}

// mkdirIn makes dir in a dir that is there, never its parents: what goes in a Desk (its state/, its orchestrator's
// cwd) never makes the Desk again once it was taken out.
func mkdirIn(dir string, perm fs.FileMode) error {
	if err := os.Mkdir(dir, perm); err != nil && !errors.Is(err, fs.ErrExist) {
		return err
	}
	return nil
}

// diskDesk is one Desk as its dir has it.
type diskDesk struct {
	name            string
	desk, env       map[string]any // desk.json's object and env.json's (nil: none, or one that can't be read)
	deskRev, envRev string         // their revs ("" = none, or one the app can't save over)
	problem         string         // why the app can't save over them ("" = it can)
	broken          string         // why the Desk can't run: a file that can't be read or isn't a JSON object ("" = it can)
}

// deskProblem stands for a Desk's env in withDesks' entries while its files can't be read: parseOrchestrators gives its
// def the reason (OrchestratorDef.Problem), so its Start is refused, never run on the default account.
type deskProblem string

// readDesks is data's Desks: each dir of desks/ under a usable name (orchestratorNameRE) holding a desk.json (a dir
// without one is no Desk: one being made, or left over), in order (config.json's desk_order), the rest after it by name.
// Its files are read through a link, as config.json's are.
func readDesks(data string, order []string) []diskDesk {
	if data == "" { // a Config with no data dir (a test's): no Desk of any disk
		return nil
	}
	root := filepath.Join(data, "desks")
	entries, _ := os.ReadDir(root)
	var out []diskDesk
	for _, e := range entries {
		dir := filepath.Join(root, e.Name())
		if info, err := os.Stat(dir); err != nil || !info.IsDir() || !orchestratorNameRE.MatchString(e.Name()) {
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
		d.problem = firstNonEmpty(deskWhy, envWhy)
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
// had them before the Desks: desk.json's keys, the dir's name, and env.json for its env (over an env desk.json may have,
// as env.json's once was over config.json's). An orchestrators config.json has itself, which prepareDesks moves out at
// the start, isn't read.
func withDesks(file map[string]any, desks []diskDesk) map[string]any {
	out := map[string]any{}
	maps.Copy(out, file)
	entries := []any{}
	for _, d := range desks {
		entry := map[string]any{}
		maps.Copy(entry, d.desk)
		entry["name"] = d.name
		env, _ := entry["env"].(map[string]any)
		merged := map[string]any{}
		maps.Copy(merged, env)
		maps.Copy(merged, d.env)
		entry["env"] = merged
		if d.broken != "" {
			entry["env"] = deskProblem(d.broken)
		}
		entries = append(entries, entry)
	}
	out["orchestrators"] = entries
	return out
}

// prepareDesks moves, at the bridge's start and before anything reads a Desk, what an older bridge kept elsewhere into
// the Desks' dirs, each step only while there is something to move, so a start cut short is finished by the next one:
//
//  1. homes/, the Desks' dirs before their name, is desks/ (renamed whole, or a dir at a time where desks/ is there).
//  2. config.json's orchestrators: an entry's keys (but its name, its env and the obsolete mode) become its Desk's
//     desk.json, and its env, env.json's (beside config.json) over it, its env.json; then config.json is written without
//     them, with desk_order for their order. That write ends the step: until then a start does it again, writing the
//     same files (config.json is what the user wrote). Before it, config.json as it was is copied to
//     <state>/backups/pre-desks-<time>/; after it, the backups of config.json and env.json (they hold the Desks' env) go
//     there, and env.json in step 3.
//     A dir of desks/ config.json doesn't name that is no Desk (no desk.json: taken out of config.json by hand) goes to
//     removed/.
//  3. an env.json beside config.json with no orchestrators there (a start cut short right after 2's write) goes there too.
//  4. each Desk's files from before its dir (moveLegacyFiles); with no Desk at all, the bridge's default is made one.
//
// A file it would write over is copied to that backup first. Each step is logged, never a value. An env.json that can't
// be read stops it, and the bridge's start: a Desk never starts without its env (its account).
func prepareDesks(configFile, data, state string, now time.Time) error {
	backup := filepath.Join(state, "backups", "pre-desks-"+now.UTC().Format("20060102T150405Z"))
	renameDesks(data)
	if err := migrateConfig(configFile, data, backup, now); err != nil {
		return err
	}
	if envFile := envFilePath(configFile); envFile != "" {
		if _, err := os.Lstat(envFile); err == nil {
			if err := keepAside(envFile, filepath.Join(backup, "env.json")); err != nil {
				logf("[desks] %s is read no more, and could not be moved to %s: %s", envFile, backup, err)
			} else {
				logf("[desks] %s is read no more (each Desk's env is in its dir): moved to %s", envFile, backup)
			}
		}
	}
	var defs []OrchestratorDef
	for _, d := range readDesks(data, nil) {
		defs = append(defs, deskDef(OrchestratorDef{Name: d.name}, data))
	}
	if len(defs) == 0 {
		def := deskDef(OrchestratorDef{Name: "default"}, data)
		err := os.MkdirAll(def.Desk, 0o700)
		if err == nil {
			err = writeFile0600(filepath.Join(def.Desk, "desk.json"), []byte("{}\n"))
		}
		if err != nil {
			return fmt.Errorf("could not make the default Desk in %s: %w", def.Desk, err)
		}
		defs = []OrchestratorDef{def}
	}
	moveLegacyFiles(defs, data, state, backup)
	return nil
}

// renameDesks is prepareDesks' first step.
func renameDesks(data string) {
	homes, desks := filepath.Join(data, "homes"), filepath.Join(data, "desks")
	if _, err := os.Lstat(homes); err != nil {
		return
	}
	if _, err := os.Lstat(desks); errors.Is(err, fs.ErrNotExist) {
		if err := os.Rename(homes, desks); err != nil {
			logf("[desks] %s stays where it is: %s", homes, err)
		} else {
			logf("[desks] %s is %s now", homes, desks)
		}
		return
	}
	entries, _ := os.ReadDir(homes)
	for _, e := range entries {
		from, to := filepath.Join(homes, e.Name()), filepath.Join(desks, e.Name())
		if _, err := os.Lstat(to); err == nil {
			logf("[desks] %s stays where it is: %s is there already", from, to)
		} else if err := os.Rename(from, to); err != nil {
			logf("[desks] %s stays where it is: %s", from, err)
		} else {
			logf("[desks] %s is %s now", from, to)
		}
	}
	os.Remove(homes) // once empty
}

// migrateConfig is prepareDesks' second step.
func migrateConfig(configFile, data, backup string, now time.Time) error {
	if configFile == "" {
		return nil
	}
	content, rev, err := readText(configFile)
	if errors.Is(err, errNotRegular) { // a link (dotfiles): never replaced, so its Desks can't be moved out of it
		if file, _ := readFileConfig(configFile); file["orchestrators"] != nil {
			return fmt.Errorf("%s isn't a regular file (a symlink?) and still has \"orchestrators\", which the bridge moves into its Desks' directories: make it a regular file for this start, then copy what that start leaves of it over the file the link points to and link it again", configFile)
		}
		return nil
	}
	if err != nil || rev == "" {
		if err != nil {
			logf("[desks] config.json isn't read for its orchestrators: %s", err)
		}
		return nil
	}
	top, err := parseObject(content)
	raw, ok := top.get("orchestrators")
	if err != nil || !ok { // not an object: the bridge starts on its defaults, as it would have
		return nil
	}
	envFile := envFilePath(configFile)
	envContent, envRev, err := readText(envFile)
	envs := jsonObject{}
	if err == nil && envRev != "" {
		envs, err = parseObject(envContent)
	}
	if err != nil {
		return fmt.Errorf("%s can't be read, isn't a regular file or isn't a JSON object (%s): fix it at the PC (a symlink: make it a regular file for this start); the Desks' env is in it, which the bridge moves into their directories", envFile, err)
	}
	type entry struct {
		name string
		obj  jsonObject
	}
	var list []entry
	var raws []json.RawMessage
	json.Unmarshal(raw, &raws) // not an array: no entry, as the bridge read none
	for _, r := range raws {   // as parseOrchestrators reads them: the first of each usable name
		obj, err := parseObject(r)
		var name string
		if n, ok := obj.get("name"); err == nil && ok {
			json.Unmarshal(n, &name)
		}
		if err == nil && orchestratorNameRE.MatchString(name) && !slices.ContainsFunc(list, func(e entry) bool { return e.name == name }) {
			list = append(list, entry{name, obj})
		}
	}
	if len(list) == 0 { // the bridge's own, with none in the file
		list = []entry{{"default", jsonObject{}}}
	}
	var names []string
	for _, e := range list {
		desk, env := slices.Clone(e.obj), jsonObject{}
		if r, ok := desk.get("env"); ok {
			if parsed, err := parseObject(r); err == nil {
				env = parsed
			}
		}
		if r, ok := envs.get(e.name); ok {
			if parsed, err := parseObject(r); err == nil {
				for _, m := range parsed {
					env.setRaw(m.Key, m.Value)
				}
			}
		}
		desk.del("name")
		desk.del("env")
		desk.del("mode")
		dir := filepath.Join(data, "desks", e.name)
		err := os.MkdirAll(dir, 0o700)
		if err == nil {
			err = replaceFile(filepath.Join(dir, "desk.json"), indented(desk), filepath.Join(backup, "desks", e.name, "desk.json"))
		}
		if err == nil && len(env) > 0 {
			err = replaceFile(filepath.Join(dir, "env.json"), indented(env), filepath.Join(backup, "desks", e.name, "env.json"))
		}
		if err != nil {
			return fmt.Errorf("could not move %s's entry of config.json into %s: %w", e.name, dir, err)
		}
		names = append(names, e.name)
	}
	// config.json as it was, then without them: the step's end (env.json, untouched so far, goes aside in step 3)
	err = os.MkdirAll(backup, 0o700)
	if err == nil {
		if err = copyFile(configFile, filepath.Join(backup, "config.json"), 0o600); errors.Is(err, fs.ErrExist) {
			err = nil
		}
	}
	if err != nil {
		return fmt.Errorf("could not copy config.json to %s before moving its orchestrators out: %w", backup, err)
	}
	top.del("orchestrators")
	top.set("desk_order", names)
	if err := writeFile0600(configFile, indented(top)); err != nil {
		return fmt.Errorf("could not write config.json without its orchestrators: %w", err)
	}
	logf("[desks] config.json's orchestrators are in desks/ now: %s (config.json as it was: %s)", strings.Join(names, ", "), backup)
	// what held their env: env.json (step 3 takes it) and the backups of config.json and env.json
	for _, b := range []string{"config.json", "env.json"} {
		from := filepath.Join(filepath.Dir(backup), b)
		if _, err := os.Lstat(from); err == nil {
			if err := keepAside(from, filepath.Join(backup, "backups", b)); err != nil {
				logf("[desks] %s (it may hold the Desks' env) could not be moved to %s: %s", from, backup, err)
			}
		}
	}
	// a dir config.json doesn't name that is no Desk: a Desk taken out of config.json by hand, before the Desks
	entries, _ := os.ReadDir(filepath.Join(data, "desks"))
	for _, e := range entries {
		dir := filepath.Join(data, "desks", e.Name())
		if _, err := os.Lstat(filepath.Join(dir, "desk.json")); err == nil || slices.Contains(names, e.Name()) || !e.IsDir() {
			continue
		}
		if to, err := removeDesk(OrchestratorDef{Name: e.Name(), Desk: dir}, now); err != nil {
			logf("[desks] %s, which config.json doesn't name, stays where it is: %s", dir, err)
		} else {
			logf("[desks] %s, which config.json doesn't name, is in %s now", dir, to)
		}
	}
	return nil
}

// replaceFile writes content to path (0600), what is there first copied to aside when it differs.
func replaceFile(path string, content []byte, aside string) error {
	if was, err := os.ReadFile(path); err == nil && !bytes.Equal(was, content) {
		if err := os.MkdirAll(filepath.Dir(aside), 0o700); err != nil {
			return err
		}
		if err := copyFile(path, aside, 0o600); err != nil && !errors.Is(err, fs.ErrExist) {
			return err
		}
	}
	return writeFile0600(path, content)
}

// keepAside moves from to aside (its dir made 0700), never over something there.
func keepAside(from, aside string) error {
	if err := os.MkdirAll(filepath.Dir(aside), 0o700); err != nil {
		return err
	}
	if _, err := os.Lstat(aside); err == nil {
		return fmt.Errorf("%s is there already", aside)
	}
	return moveTree(from, aside)
}

// legacyFile is one of a Desk's files where a bridge from before the Desks' dirs kept it: rel under root ("data" or
// "state", its name in the backup), and where it goes now.
type legacyFile struct{ root, rel, to string }

func legacyDeskFiles(def OrchestratorDef) []legacyFile {
	return []legacyFile{
		{"data", filepath.Join("orchestrators", def.Name), def.Dir},
		{"state", filepath.Join("headless", def.Name+".json"), def.stateFile("session.json")},
		{"state", filepath.Join("todos", def.Name+".json"), def.stateFile("todos.json")},
		{"state", filepath.Join("schedules", def.Name+".json"), def.stateFile("schedules.json")},
		{"state", filepath.Join("backups", "local-"+def.Name+".md"), filepath.Join(def.Desk, "backups", "local.md")},
	}
}

// moveLegacyFiles is prepareDesks' last step: it makes each Desk's dir (0700) and moves into it what a bridge from
// before the Desks' dirs kept of it elsewhere (legacyDeskFiles). Each file goes on its own, only while it is there and its
// new place isn't; each is first copied, as it was, to backup (data/…, state/…: the old paths). The old MCP config goes:
// each start writes it anew, and the stop revoked its bearer. What no Desk has stays where it is, named in the log: it
// may be another bridge's (a dev run on the same data dir). The Claude Code project dir of the old cwd stays too:
// --resume finds the session there and goes on in its file (hasTranscript, checked live on 2.1.322).
func moveLegacyFiles(defs []OrchestratorDef, data, state, backup string) {
	roots := map[string]string{"data": data, "state": state}
	movedAny := false
	for _, def := range defs {
		if err := os.MkdirAll(def.Desk, 0o700); err != nil {
			logf("[desks] %s: could not make %s: %s", def.Name, def.Desk, err)
			continue
		}
		var moved []string
		for _, f := range legacyDeskFiles(def) {
			from := filepath.Join(roots[f.root], f.rel)
			if _, err := os.Lstat(from); err != nil {
				continue
			}
			if _, err := os.Lstat(f.to); err == nil {
				logf("[desks] %s: %s stays where it is: %s is there already", def.Name, from, f.to)
				continue
			}
			err := os.MkdirAll(filepath.Join(backup, f.root, filepath.Dir(f.rel)), 0o700)
			if err == nil {
				err = copyTree(from, filepath.Join(backup, f.root, f.rel))
			}
			if err != nil {
				logf("[desks] %s: %s not moved: it could not be copied to %s first: %s", def.Name, from, backup, err)
				continue
			}
			if err := os.MkdirAll(filepath.Dir(f.to), 0o700); err != nil {
				logf("[desks] %s: %s not moved: %s", def.Name, from, err)
				continue
			}
			if err := moveTree(from, f.to); err != nil {
				logf("[desks] %s: %s not moved: %s", def.Name, from, err)
				continue
			}
			moved = append(moved, f.rel)
		}
		os.Remove(filepath.Join(state, "headless", def.Name+".mcp.json"))
		if len(moved) > 0 {
			movedAny = true
			logf("[desks] %s: moved into %s: %s (as they were: %s)", def.Name, def.Desk, strings.Join(moved, ", "), backup)
		}
	}
	if !movedAny {
		return
	}
	var left []string
	for _, d := range []string{filepath.Join(data, "orchestrators"), filepath.Join(state, "headless"), filepath.Join(state, "todos"), filepath.Join(state, "schedules")} {
		if err := os.Remove(d); err == nil || errors.Is(err, fs.ErrNotExist) { // gone once empty
			continue
		}
		entries, _ := os.ReadDir(d)
		for _, e := range entries {
			left = append(left, filepath.Join(d, e.Name()))
		}
	}
	entries, _ := os.ReadDir(filepath.Join(state, "backups"))
	for _, e := range entries {
		if strings.HasPrefix(e.Name(), "local-") && strings.HasSuffix(e.Name(), ".md") {
			left = append(left, filepath.Join(state, "backups", e.Name()))
		}
	}
	if len(left) > 0 {
		slices.Sort(left)
		logf("[desks] left where they were, as no Desk has them: %s", strings.Join(left, ", "))
	}
}

// moveTree renames from to to, or copies it there and removes it when they are on two file systems.
func moveTree(from, to string) error {
	err := os.Rename(from, to)
	if !errors.Is(err, syscall.EXDEV) {
		return err
	}
	if err := copyTree(from, to); err != nil {
		os.RemoveAll(to)
		return err
	}
	return os.RemoveAll(from)
}

// copyTree copies the file or dir at from to to, which isn't there: dirs, regular files and symlinks as they are,
// with their permissions (a dir's owner keeps rwx); anything else (a socket, a pipe) is left out.
func copyTree(from, to string) error {
	return filepath.WalkDir(from, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		rel, err := filepath.Rel(from, p)
		if err != nil {
			return err
		}
		dst := filepath.Join(to, rel)
		info, err := d.Info()
		if err != nil {
			return err
		}
		switch {
		case d.IsDir():
			return os.Mkdir(dst, info.Mode().Perm()|0o700)
		case d.Type()&fs.ModeSymlink != 0:
			link, err := os.Readlink(p)
			if err == nil {
				err = os.Symlink(link, dst)
			}
			return err
		case d.Type().IsRegular():
			return copyFile(p, dst, info.Mode().Perm())
		}
		return nil
	})
}

func copyFile(from, to string, perm fs.FileMode) error {
	src, err := os.Open(from)
	if err != nil {
		return err
	}
	defer src.Close()
	dst, err := os.OpenFile(to, os.O_WRONLY|os.O_CREATE|os.O_EXCL, perm)
	if err != nil {
		return err
	}
	_, err = io.Copy(dst, src)
	if cerr := dst.Close(); err == nil {
		err = cerr
	}
	return err
}

// removeDesk moves the dir of a Desk taken out to <data>/removed/<name>-<time>/, where it waits for the user to delete
// it (its to-dos, session, rules and env with it), or to move it back. A Desk with no dir has nothing to move ("").
func removeDesk(def OrchestratorDef, now time.Time) (string, error) {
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

// stopGoneDesks stops the child of a Desk whose dir was deleted by hand (each minute): deleting it takes the Desk out,
// and its child would run on with none of its files until the restart.
func (s *server) stopGoneDesks() {
	for _, h := range s.headless {
		if _, running := h.view(); !running || h.def.Desk == "" {
			continue
		}
		if _, err := os.Lstat(h.def.Desk); errors.Is(err, fs.ErrNotExist) {
			logf("[desks] %s: its directory %s is gone: its orchestrator stops", h.def.Name, h.def.Desk)
			s.bg.Go(func() { h.Stop() })
		}
	}
}
