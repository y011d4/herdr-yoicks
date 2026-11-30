package bridge

// A Home's own dir, <data>/homes/<name>/ (data = $XDG_DATA_HOME or ~/.local/share, + herdr-yoicks): what yoicks
// keeps of one Home is in it, so a Home taken out (Settings → Homes) is that one dir moved to <data>/removed/,
// and nothing of it stays elsewhere.
//
//	homes/<name>/           0700
//	├── state/              0700, each file 0600: its session (session.json: headless.go), its child's MCP config
//	│                       (mcp.json), its to-dos (todos.json: todo.go) and its schedules' runs (schedules.json)
//	├── backups/local.md/   local.md before each save from the app (rules.go)
//	└── orchestrator/       its orchestrator's cwd (orchestrator.go): CLAUDE.md, rules.md, local.md, .claude/
//
// Its entry in config.json and its env in env.json are where they were. A bridge from before the Home dirs kept these
// elsewhere: prepareHomes moves them in at the bridge's start.

import (
	"errors"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"syscall"
	"time"
)

// homeDef is def with its dirs in data: its Home and its orchestrator's cwd.
func homeDef(def OrchestratorDef, data string) OrchestratorDef {
	def.Home = filepath.Join(data, "homes", def.Name)
	def.Dir = filepath.Join(def.Home, "orchestrator")
	return def
}

// stateFile is one of the files yoicks keeps for d, in its Home's state/.
func (d OrchestratorDef) stateFile(name string) string { return filepath.Join(d.Home, "state", name) }

// writeHomeFile writes one of a Home's files (0600), making the dir it goes in (0700) only under one that is there: a
// Home taken out meanwhile (moved to removed/, its runner left until the restart) is never made again by a write.
func writeHomeFile(path string, b []byte) error {
	if !filepath.IsAbs(path) { // a def with no Home (a test's): never a file in the cwd
		return errors.New("no Home dir for " + path)
	}
	if err := mkdirIn(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	return writeFile0600(path, b)
}

// mkdirIn makes dir in a dir that is there, never its parents: what goes in a Home (its state/, its orchestrator's
// cwd) never makes the Home again once it was taken out.
func mkdirIn(dir string, perm fs.FileMode) error {
	if err := os.Mkdir(dir, perm); err != nil && !errors.Is(err, fs.ErrExist) {
		return err
	}
	return nil
}

// legacyFile is one of a Home's files where a bridge from before the Home dirs kept it: rel under root ("data" or
// "state", its name in the backup), and where it goes now.
type legacyFile struct{ root, rel, to string }

func legacyHomeFiles(def OrchestratorDef) []legacyFile {
	return []legacyFile{
		{"data", filepath.Join("orchestrators", def.Name), def.Dir},
		{"state", filepath.Join("headless", def.Name+".json"), def.stateFile("session.json")},
		{"state", filepath.Join("todos", def.Name+".json"), def.stateFile("todos.json")},
		{"state", filepath.Join("schedules", def.Name+".json"), def.stateFile("schedules.json")},
		{"state", filepath.Join("backups", "local-"+def.Name+".md"), filepath.Join(def.Home, "backups", "local.md")},
	}
}

// prepareHomes makes each Home's dir (0700) and moves into it what a bridge from before the Home dirs kept of it
// elsewhere (legacyHomeFiles), at the bridge's start, before anything reads them. Each file goes on its own, only while
// it is there and its new place isn't, so a start cut short is finished by the next one; each is first copied, as it
// was, to <state>/backups/pre-homes-<time>/ (data/…, state/…: the old paths). The old MCP config goes: each start
// writes it anew, and the stop revoked its bearer. What no Home of config.json has stays where it is, named in the log:
// it may be another bridge's (a dev run on the same data dir). The Claude Code project dir of the old cwd stays too:
// --resume finds the session there and goes on in its file (hasTranscript, checked live on 2.1.322).
func prepareHomes(defs []OrchestratorDef, data, state string, now time.Time) {
	roots := map[string]string{"data": data, "state": state}
	backup := filepath.Join(state, "backups", "pre-homes-"+now.UTC().Format("20060102T150405Z"))
	movedAny := false
	for _, def := range defs {
		if err := os.MkdirAll(def.Home, 0o700); err != nil {
			logf("[homes] %s: could not make %s: %s", def.Name, def.Home, err)
			continue
		}
		var moved []string
		for _, f := range legacyHomeFiles(def) {
			from := filepath.Join(roots[f.root], f.rel)
			if _, err := os.Lstat(from); err != nil {
				continue
			}
			if _, err := os.Lstat(f.to); err == nil {
				logf("[homes] %s: %s stays where it is: %s is there already", def.Name, from, f.to)
				continue
			}
			err := os.MkdirAll(filepath.Join(backup, f.root, filepath.Dir(f.rel)), 0o700)
			if err == nil {
				err = copyTree(from, filepath.Join(backup, f.root, f.rel))
			}
			if err != nil {
				logf("[homes] %s: %s not moved: it could not be copied to %s first: %s", def.Name, from, backup, err)
				continue
			}
			if err := os.MkdirAll(filepath.Dir(f.to), 0o700); err != nil {
				logf("[homes] %s: %s not moved: %s", def.Name, from, err)
				continue
			}
			if err := moveTree(from, f.to); err != nil {
				logf("[homes] %s: %s not moved: %s", def.Name, from, err)
				continue
			}
			moved = append(moved, f.rel)
		}
		os.Remove(filepath.Join(state, "headless", def.Name+".mcp.json"))
		if len(moved) > 0 {
			movedAny = true
			logf("[homes] %s: moved into %s: %s (as they were: %s)", def.Name, def.Home, strings.Join(moved, ", "), backup)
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
		logf("[homes] left where they were, as no Home of config.json has them: %s", strings.Join(left, ", "))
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

// removeHome moves the dir of a Home taken out of config.json to <data>/removed/<name>-<time>/, where it waits for
// the user to delete it (its to-dos, session and rules with it), or to move it back and put the Home in again. A Home
// with no dir has nothing to move ("").
func removeHome(def OrchestratorDef, now time.Time) (string, error) {
	if _, err := os.Lstat(def.Home); errors.Is(err, fs.ErrNotExist) {
		return "", nil
	}
	dir := filepath.Join(filepath.Dir(filepath.Dir(def.Home)), "removed")
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return "", err
	}
	to := filepath.Join(dir, def.Name+"-"+now.UTC().Format("20060102T150405.000Z"))
	return to, os.Rename(def.Home, to)
}
