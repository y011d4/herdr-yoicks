package bridge

// Saving, from the web UI, a file the user also edits by hand (an orchestrator's local.md): the
// file is replaced whole, and only while it still is what the editor read (its rev), so an edit
// made on the PC meanwhile is never written over unseen. What a save replaces is kept under
// <state>/backups, and the write is a rename, so no reader ever sees half of it.

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"sync"
	"time"
)

var (
	// errChanged: the file isn't what the editor read any more.
	errChanged = errors.New("the file changed on disk")
	// errNotRegular: a symlink (into the user's dotfiles, say) or anything else a rename would
	// replace with a plain file.
	errNotRegular = errors.New("not a regular file")
)

// keptBackups is how many earlier versions of one file stay under <state>/backups.
const keptBackups = 20

// ponytail: one save at a time over every file (saves are a person's taps); a lock per path if
// they ever queue.
var saveMu sync.Mutex

// textRev names a content: what a save says it edits.
func textRev(content []byte) string {
	sum := sha256.Sum256(content)
	return hex.EncodeToString(sum[:8])
}

// readText is path's content and its rev; a file that doesn't exist is empty, with rev "".
// errNotRegular for one a save would refuse (its content is still returned).
func readText(path string) (content []byte, rev string, err error) {
	info, err := os.Lstat(path)
	if errors.Is(err, fs.ErrNotExist) {
		return nil, "", nil
	} else if err != nil {
		return nil, "", err
	}
	if content, err = os.ReadFile(path); err != nil {
		return nil, "", err
	}
	if !info.Mode().IsRegular() {
		err = errNotRegular
	}
	return content, textRev(content), err
}

// saveText makes content path's content, while the file still has baseRev ("" = it doesn't exist):
// otherwise errChanged, with what is there now. What it replaces is kept in backupDir under now's
// time (the newest keptBackups stay); the file keeps its mode (a new one: 0600).
func saveText(path, backupDir, baseRev string, content []byte, now time.Time) (current []byte, err error) {
	saveMu.Lock()
	defer saveMu.Unlock()
	current, rev, err := readText(path)
	if err != nil {
		return current, err
	}
	if rev != baseRev {
		return current, errChanged
	}
	mode := fs.FileMode(0o600)
	if rev != "" {
		if bytes.Equal(current, content) {
			return nil, nil
		}
		if info, err := os.Stat(path); err == nil {
			mode = info.Mode().Perm()
		}
		if err := keepBackup(backupDir, current, now); err != nil {
			return nil, err
		}
	}
	return nil, writeFileAtomic(path, content, mode)
}

// keepBackup writes content into dir under now's time (0600: a config holds what the UI masks) and
// drops all but the newest keptBackups.
func keepBackup(dir string, content []byte, now time.Time) error {
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	// the names sort by time; a second save within the same millisecond replaces the first's
	if err := os.WriteFile(filepath.Join(dir, now.UTC().Format("20060102T150405.000Z")), content, 0o600); err != nil {
		return err
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		return err
	}
	var names []string
	for _, e := range entries {
		names = append(names, e.Name())
	}
	slices.Sort(names)
	for _, old := range names[:max(0, len(names)-keptBackups)] {
		os.Remove(filepath.Join(dir, old))
	}
	return nil
}

// writeFileAtomic writes path through a temporary file beside it and a rename.
func writeFileAtomic(path string, content []byte, mode fs.FileMode) error {
	f, err := os.CreateTemp(filepath.Dir(path), "."+filepath.Base(path)+"-*")
	if err != nil {
		return err
	}
	_, err = f.Write(content)
	if err == nil {
		err = f.Chmod(mode)
	}
	if err == nil {
		err = f.Sync() // on disk before it takes the name: a crash leaves the old file or the new one
	}
	if cerr := f.Close(); err == nil {
		err = cerr
	}
	if err == nil {
		err = os.Rename(f.Name(), path)
	}
	if err != nil {
		os.Remove(f.Name())
	}
	return err
}
