// Package fsx is the bridge's file handling for what the web UI edits: a save that replaces a file whole only while it
// is still what the editor read (save.go), a dir made only in one that is there, and a JSON object edited in place
// (object.go).
//
// A file the user also edits by hand (an orchestrator's local.md, config.json) is replaced whole, and only while it
// still has the rev the editor read, so an edit made on the PC meanwhile is never written over unseen. What a save
// replaces is kept in a backups dir, and the write is a rename, so no reader ever sees half of it.
package fsx

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"sync"
	"syscall"
	"time"
)

var (
	// ErrChanged: the file isn't what the editor read any more.
	ErrChanged = errors.New("the file changed on disk")
	// ErrNotRegular: a symlink (into the user's dotfiles, say) or anything else that isn't a plain file: neither read
	// nor replaced.
	ErrNotRegular = errors.New("not a regular file")
)

// keptBackups is how many earlier versions of one file stay in its backups dir.
const keptBackups = 20

// ponytail: one save at a time over every file (saves are a person's taps); a lock per path if they ever queue.
var saveMu sync.Mutex

// saveLooked runs right after SaveText's last look at the file, before it replaces it (tests: what another program
// does in that instant).
var saveLooked = func() {}

// Rev names a content: what a save says it edits.
func Rev(content []byte) string {
	sum := sha256.Sum256(content)
	return hex.EncodeToString(sum[:8])
}

// ReadText is path's content and its rev; a file that doesn't exist is empty, with rev "". ErrNotRegular, with no
// content, for anything but a regular file. A symlink would lead the read to whatever it points at (the routes read
// their one file, nothing else), and a pipe would wait for its writer: the open follows no link and waits for nothing,
// and what it opened is looked at before it is read, so a file swapped for one of those in between is refused all the
// same.
func ReadText(path string) (content []byte, rev string, err error) {
	f, err := os.OpenFile(path, os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
	switch {
	case errors.Is(err, fs.ErrNotExist):
		return nil, "", nil
	case errors.Is(err, syscall.ELOOP), errors.Is(err, syscall.EMLINK): // a symlink (Linux, the BSDs)
		return nil, "", ErrNotRegular
	case err != nil:
		return nil, "", err
	}
	defer f.Close()
	if info, err := f.Stat(); err != nil {
		return nil, "", err
	} else if !info.Mode().IsRegular() {
		return nil, "", ErrNotRegular
	}
	if content, err = io.ReadAll(f); err != nil {
		return nil, "", err
	}
	return content, Rev(content), nil
}

// SaveText makes content path's content, while the file still has baseRev ("" = it doesn't exist): otherwise
// ErrChanged, with what is there now. What it replaces is kept in backupDir under now's time (the newest keptBackups
// stay). The file is 0600 after it, whatever it was: an env.json holds what the UI masks (a Desk's env), and a 0644 one
// made by hand is tightened by its first save.
func SaveText(path, backupDir, baseRev string, content []byte, now time.Time) (current []byte, err error) {
	saveMu.Lock()
	defer saveMu.Unlock()
	// a first look, before anything is written: a save of an old text, or of the same one, ends here (also where the
	// directory takes no new file)
	if current, rev, err := ReadText(path); err != nil {
		return current, err
	} else if rev != baseRev {
		return current, ErrChanged
	} else if rev != "" && bytes.Equal(current, content) {
		return nil, nil
	}
	// written and on disk first, beside the file, so that nothing slow stands between the last look at the file and its
	// replacement
	f, err := os.CreateTemp(filepath.Dir(path), "."+filepath.Base(path)+"-*") // 0600
	if err != nil {
		return nil, err
	}
	tmp := f.Name()
	defer os.Remove(tmp) // gone already once it took the name
	_, err = f.Write(content)
	if err == nil {
		err = f.Sync() // a crash leaves the old file or the new one
	}
	if cerr := f.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		return nil, err
	}
	current, rev, err := ReadText(path)
	if err != nil {
		return current, err
	}
	if rev != baseRev {
		return current, ErrChanged
	}
	saveLooked()
	if rev == "" {
		// no file: a link never replaces one made meanwhile
		if err := os.Link(tmp, path); errors.Is(err, fs.ErrExist) {
			if current, _, err = ReadText(path); err != nil { // what took the name is no file
				return current, err
			}
			return current, ErrChanged
		} else {
			return nil, err
		}
	}
	// backups/ (its file's dir's dir) too: each file's dir of them is made under it
	if err := MkdirPrivate(filepath.Dir(backupDir)); err != nil {
		return nil, err
	}
	if err := MkdirPrivate(backupDir); err != nil {
		return nil, err
	}
	// 0600, as the file. Named by the time, then what it holds: two saves in one millisecond keep both
	backup := filepath.Join(backupDir, now.UTC().Format("20060102T150405.000Z")+"-"+Rev(current)[:8])
	made, err := writeNew(backup, current)
	if err != nil {
		return nil, err
	}
	// ponytail: an edit by another program between the look above and this rename (one small write apart) is replaced
	// unseen, its text in no backup. No editor takes a lock the bridge could hold; an exchange of the two names
	// (renameat2 RENAME_EXCHANGE, then a look at what came out) would close it on Linux, if a person ever saves on two
	// devices within that instant.
	if err := os.Rename(tmp, path); err != nil {
		if made {
			os.Remove(backup) // nothing was replaced
		}
		return nil, err
	}
	pruneBackups(backupDir)
	return nil, nil
}

// writeNew writes content to a file that isn't there yet (0600), and says whether it made it: one already under that
// name holds the same content (the name has its rev) and is left as it is. Half of one (a full disk) is taken away
// again: it would count as a version kept.
func writeNew(path string, content []byte) (made bool, err error) {
	f, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if errors.Is(err, fs.ErrExist) {
		return false, nil
	} else if err != nil {
		return false, err
	}
	_, err = f.Write(content)
	if cerr := f.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		os.Remove(path)
	}
	return err == nil, err
}

// pruneBackups drops all but the newest keptBackups of dir (their names sort by time).
func pruneBackups(dir string) {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return
	}
	var names []string
	for _, e := range entries {
		names = append(names, e.Name())
	}
	slices.Sort(names)
	for _, old := range names[:max(0, len(names)-keptBackups)] {
		os.Remove(filepath.Join(dir, old))
	}
}

// MkdirIn makes dir in a dir that is there, never its parents: what goes in a Desk (its state/, its orchestrator's
// cwd) never makes the Desk again once it was taken out.
func MkdirIn(dir string, perm fs.FileMode) error {
	if err := os.Mkdir(dir, perm); err != nil && !errors.Is(err, fs.ErrExist) {
		return err
	}
	return nil
}

// MkdirPrivate makes dir 0700 (a parent it has to make too), and makes a dir that is there 0700 as well: a mode applies
// only to a dir made, and the bridge's state and backups hold what others must not list. A symlink in dir's place is left as it is
// (its target is the user's own, as for a save): the dir is opened without following one and chmodded by that
// descriptor, so one put there meanwhile is never followed either. Only dir itself is tightened, never its parents.
func MkdirPrivate(dir string) error {
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	return tightenDir(dir)
}

func tightenDir(dir string) error {
	f, err := os.OpenFile(dir, os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_DIRECTORY, 0)
	switch {
	case errors.Is(err, syscall.ELOOP), errors.Is(err, syscall.ENOTDIR): // a symlink (ENOTDIR on Linux, ELOOP on the BSDs)
		return nil
	case err != nil:
		return err
	}
	defer f.Close()
	if info, err := f.Stat(); err != nil || info.Mode().Perm() == 0o700 {
		return err
	}
	return f.Chmod(0o700)
}

// WritePrivate replaces path with data through a fresh 0600 temp file in the same dir and a rename, so the content is
// never readable under another mode.
func WritePrivate(path string, data []byte) error {
	f, err := os.CreateTemp(filepath.Dir(path), ".token-*") // created 0600
	if err != nil {
		return err
	}
	_, werr := f.Write(data)
	cerr := f.Close()
	if werr == nil && cerr == nil {
		werr = os.Rename(f.Name(), path)
	}
	if werr == nil {
		werr = cerr
	}
	if werr != nil {
		os.Remove(f.Name())
	}
	return werr
}

// WriteIn writes one of a Desk's files (0600), making the dir it goes in (0700) only under one that is there: a Desk
// taken out meanwhile (moved to removed/, its runner left until the restart) is never made again by a write.
func WriteIn(path string, b []byte) error {
	if !filepath.IsAbs(path) { // a def with no Desk (a test's): never a file in the cwd
		return errors.New("no Desk dir for " + path)
	}
	if err := MkdirIn(filepath.Dir(path), 0o700); err != nil {
		return err
	} else if err := tightenDir(filepath.Dir(path)); err != nil {
		return err
	}
	return WritePrivate(path, b)
}
