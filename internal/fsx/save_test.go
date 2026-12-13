package fsx

import (
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"syscall"
	"testing"
	"time"
)

func TestSaveText(t *testing.T) {
	dir := t.TempDir()
	path, backups := filepath.Join(dir, "local.md"), filepath.Join(dir, "state", "backups", "local-h1.md")
	at := time.Date(2026, 11, 29, 12, 0, 0, 0, time.UTC)
	read := func() string {
		b, _ := os.ReadFile(path)
		return string(b)
	}
	kept := func() []string {
		entries, _ := os.ReadDir(backups)
		var names []string
		for _, e := range entries {
			names = append(names, e.Name())
		}
		return names
	}

	// no file yet: rev "", and a save that names another rev finds nothing to edit
	if content, rev, err := ReadText(path); content != nil || rev != "" || err != nil {
		t.Fatalf("missing: %q %q %v", content, rev, err)
	}
	if _, err := SaveText(path, backups, Rev([]byte("x")), []byte("a\n"), at); !errors.Is(err, ErrChanged) {
		t.Fatalf("a save over a file that is gone: %v", err)
	}
	if _, err := SaveText(path, backups, "", []byte("one\n"), at); err != nil || read() != "one\n" || len(kept()) != 0 {
		t.Fatalf("the first save: %v %q %v", err, read(), kept())
	}
	if info, _ := os.Stat(path); info.Mode().Perm() != 0o600 {
		t.Errorf("a new file's mode: %v", info.Mode())
	}

	// a save of what the editor read replaces it and keeps what it replaced; a looser file comes out
	// 0600 (a config.json made by hand, holding a Desk's secrets)
	os.Chmod(path, 0o644)
	if _, err := SaveText(path, backups, Rev([]byte("one\n")), []byte("two\n"), at.Add(time.Second)); err != nil || read() != "two\n" {
		t.Fatalf("save: %v %q", err, read())
	}
	if info, _ := os.Stat(path); info.Mode().Perm() != 0o600 {
		t.Errorf("the mode after a save: %v", info.Mode())
	}
	// named by the time, then by what it holds
	first := "20261129T120001.000Z-" + Rev([]byte("one\n"))[:8]
	if b, _ := os.ReadFile(filepath.Join(backups, first)); string(b) != "one\n" {
		t.Errorf("the backup: %q (%v)", b, kept())
	}
	if info, _ := os.Stat(filepath.Join(backups, first)); info == nil || info.Mode().Perm() != 0o600 {
		t.Errorf("the backup's mode: %v", info)
	}
	if entries, _ := os.ReadDir(dir); len(entries) != 2 { // local.md and state: no temporary file left
		t.Errorf("left beside it: %v", entries)
	}

	// changed on disk meanwhile (the PC's editor): refused, with what is there now, nothing written
	os.WriteFile(path, []byte("theirs\n"), 0o644)
	current, err := SaveText(path, backups, Rev([]byte("two\n")), []byte("mine\n"), at.Add(2*time.Second))
	if !errors.Is(err, ErrChanged) || string(current) != "theirs\n" || read() != "theirs\n" || len(kept()) != 1 {
		t.Fatalf("conflict: %v %q %q %v", err, current, read(), kept())
	}
	// the same text again: nothing to keep
	if _, err := SaveText(path, backups, Rev([]byte("theirs\n")), []byte("theirs\n"), at.Add(3*time.Second)); err != nil || len(kept()) != 1 {
		t.Fatalf("unchanged: %v %v", err, kept())
	}

	// two saves within one millisecond keep both of what they replaced
	for _, next := range []string{"quick one\n", "quick two\n"} {
		before := read()
		if _, err := SaveText(path, backups, Rev([]byte(before)), []byte(next), at.Add(4*time.Second)); err != nil {
			t.Fatal(err)
		}
	}
	if names := kept(); len(names) != 3 || !strings.HasPrefix(names[1], "20261129T120004.000Z-") || !strings.HasPrefix(names[2], "20261129T120004.000Z-") {
		t.Fatalf("two in one millisecond: %v", names)
	}
	// a save that can't replace the file (its directory takes no new file) leaves no backup of it behind
	if os.Getuid() != 0 {
		os.Chmod(dir, 0o500)
		if _, err := SaveText(path, backups, Rev([]byte(read())), []byte("never\n"), at.Add(5*time.Second)); err == nil {
			t.Error("a save into a read-only directory")
		}
		os.Chmod(dir, 0o700)
		if len(kept()) != 3 || read() != "quick two\n" {
			t.Errorf("after a failed save: %v %q", kept(), read())
		}
	}

	// only the newest keptBackups stay
	text := "quick two\n"
	for i := range keptBackups + 5 {
		next := "v" + strings.Repeat("i", i) + "\n"
		if _, err := SaveText(path, backups, Rev([]byte(text)), []byte(next), at.Add(time.Duration(10+i)*time.Second)); err != nil {
			t.Fatal(err)
		}
		text = next
	}
	names := kept()
	if len(names) != keptBackups || !strings.HasPrefix(names[0], "20261129T120015.000Z-") || !strings.HasPrefix(names[len(names)-1], "20261129T120034.000Z-") {
		t.Errorf("kept: %d %v", len(names), names)
	}

	// a symlink (into the user's dotfiles, say) is never replaced with a file
	target, link := filepath.Join(dir, "dotfiles.md"), filepath.Join(dir, "link.md")
	os.WriteFile(target, []byte("linked\n"), 0o644)
	if err := os.Symlink(target, link); err != nil {
		t.Fatal(err)
	}
	if content, rev, err := ReadText(link); content != nil || rev != "" || !errors.Is(err, ErrNotRegular) {
		t.Errorf("a symlink is read: %q %q %v", content, rev, err)
	}
	for _, rev := range []string{"", Rev([]byte("linked\n"))} {
		if _, err := SaveText(link, backups, rev, []byte("new\n"), at); !errors.Is(err, ErrNotRegular) {
			t.Errorf("a save over a symlink: %v", err)
		}
	}
	if info, _ := os.Lstat(link); info.Mode()&os.ModeSymlink == 0 {
		t.Error("the symlink was replaced")
	}
	if b, _ := os.ReadFile(target); string(b) != "linked\n" {
		t.Errorf("its target: %q", b)
	}
	// what isn't a file, or a link to one, is never opened (a pipe would wait for its writer) nor replaced
	fifo, dangling, sub := filepath.Join(dir, "pipe.md"), filepath.Join(dir, "dangling.md"), filepath.Join(dir, "sub.md")
	if err := syscall.Mkfifo(fifo, 0o600); err != nil {
		t.Fatal(err)
	}
	os.Symlink(filepath.Join(dir, "nowhere"), dangling)
	os.Symlink(fifo, filepath.Join(dir, "to-pipe.md"))
	os.Mkdir(sub, 0o700)
	for _, p := range []string{fifo, dangling, sub, filepath.Join(dir, "to-pipe.md")} {
		if content, rev, err := ReadText(p); content != nil || rev != "" || !errors.Is(err, ErrNotRegular) {
			t.Errorf("%s: %q %q %v", filepath.Base(p), content, rev, err)
		}
		if _, err := SaveText(p, backups, "", []byte("new\n"), at); !errors.Is(err, ErrNotRegular) {
			t.Errorf("a save over %s: %v", filepath.Base(p), err)
		}
	}
	if _, err := os.Stat(filepath.Join(dir, "nowhere")); err == nil {
		t.Error("a save went through a dangling link")
	}
	// made where the editor read none: never replaced, not even one made after the save's last look (the
	// first save is a link, which takes no name in use)
	fresh := filepath.Join(dir, "fresh.md")
	saveLooked = func() { os.WriteFile(fresh, []byte("theirs\n"), 0o644) }
	current, err = SaveText(fresh, backups, "", []byte("mine\n"), at)
	saveLooked = func() {}
	if b, _ := os.ReadFile(fresh); !errors.Is(err, ErrChanged) || string(current) != "theirs\n" || string(b) != "theirs\n" {
		t.Errorf("a first save over a file made in that instant: %q %v, the file %q", current, err, b)
	}
	if current, err := SaveText(fresh, backups, "", []byte("mine\n"), at); !errors.Is(err, ErrChanged) || string(current) != "theirs\n" {
		t.Errorf("a first save over a file made before it: %q %v", current, err)
	}
	// a stale save is told so even where nothing can be written (the look comes before the temporary file)
	if os.Getuid() != 0 {
		os.Chmod(dir, 0o500)
		if current, err := SaveText(fresh, backups, "", []byte("mine\n"), at); !errors.Is(err, ErrChanged) || string(current) != "theirs\n" {
			t.Errorf("a stale save into a read-only directory: %q %v", current, err)
		}
		os.Chmod(dir, 0o700)
	}
	if entries, _ := os.ReadDir(dir); slices.ContainsFunc(entries, func(e os.DirEntry) bool { return strings.HasPrefix(e.Name(), ".") }) {
		t.Errorf("a temporary file is left: %v", entries)
	}
}

// MkdirIn makes a dir (0700) in one that is there, never its parents, and takes one already there, made 0700 too.
func TestMkdirIn(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "state")
	for range 2 {
		if err := MkdirIn(dir); err != nil {
			t.Fatal(err)
		}
	}
	if info, _ := os.Stat(dir); info == nil || info.Mode().Perm() != 0o700 {
		t.Errorf("made: %v", info)
	}
	os.Chmod(dir, 0o755)
	if err := MkdirIn(dir); err != nil || modeOf(t, dir) != 0o700 {
		t.Errorf("one there, looser: %v %o", err, modeOf(t, dir))
	}
	if err := MkdirIn(filepath.Join(dir, "gone", "state")); err == nil {
		t.Error("made its parent too")
	}
}

// WriteIn writes a 0600 file through a temp file, its dir made (0700) only in one that is there; a relative path, or a
// dir it can't write in, is an error and leaves nothing.
func TestWriteIn(t *testing.T) {
	desk := t.TempDir()
	file := filepath.Join(desk, "state", "todos.json")
	for _, content := range []string{"[]", "[1]"} {
		if err := WriteIn(file, []byte(content)); err != nil {
			t.Fatal(err)
		}
	}
	if b, _ := os.ReadFile(file); string(b) != "[1]" {
		t.Errorf("%q", b)
	}
	for path, perm := range map[string]os.FileMode{file: 0o600, filepath.Dir(file): 0o700} {
		if info, _ := os.Stat(path); info == nil || info.Mode().Perm() != perm {
			t.Errorf("%s: %v", path, info)
		}
	}
	for _, path := range []string{filepath.Join("state", "todos.json"), filepath.Join(desk, "gone", "state", "todos.json"), filepath.Join(file, "x")} {
		if err := WriteIn(path, nil); err == nil {
			t.Errorf("%s written", path)
		}
	}
	if err := WritePrivate(filepath.Join(desk, "nope", "x"), nil); err == nil {
		t.Error("written in no dir")
	}
	if entries, _ := os.ReadDir(filepath.Dir(file)); len(entries) != 1 {
		t.Errorf("a temporary file is left: %v", entries)
	}
}

// loose makes dir (and what is above it that the test made) 0755 whatever the umask.
func loose(t *testing.T, dirs ...string) {
	t.Helper()
	for _, d := range dirs {
		if err := os.Chmod(d, 0o755); err != nil {
			t.Fatal(err)
		}
	}
}

func modeOf(t *testing.T, path string) os.FileMode {
	t.Helper()
	info, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	return info.Mode().Perm()
}

// MkdirPrivate makes a dir and its parents 0700, and makes one that is there 0700 too; a symlink is left alone, its
// target (the user's own) with it; what isn't a dir is an error.
func TestMkdirPrivate(t *testing.T) {
	root := t.TempDir()
	deep := filepath.Join(root, "a", "b")
	if err := MkdirPrivate(deep); err != nil || modeOf(t, deep) != 0o700 || modeOf(t, filepath.Dir(deep)) != 0o700 {
		t.Fatalf("made: %v, %v", err, modeOf(t, deep))
	}
	loose(t, deep)
	if err := MkdirPrivate(deep); err != nil || modeOf(t, deep) != 0o700 {
		t.Errorf("a loose dir that was there: %v, %v", err, modeOf(t, deep))
	}
	if err := MkdirPrivate(deep); err != nil || modeOf(t, deep) != 0o700 { // already tight: as it was
		t.Errorf("a tight dir: %v, %v", err, modeOf(t, deep))
	}

	target := filepath.Join(root, "theirs")
	if err := os.Mkdir(target, 0o755); err != nil {
		t.Fatal(err)
	}
	loose(t, target)
	link := filepath.Join(root, "link")
	if err := os.Symlink(target, link); err != nil {
		t.Fatal(err)
	}
	if err := MkdirPrivate(link); err != nil || modeOf(t, target) != 0o755 {
		t.Errorf("a symlink to a dir: %v, its target %v", err, modeOf(t, target))
	}
	if info, _ := os.Lstat(link); info == nil || info.Mode()&os.ModeSymlink == 0 {
		t.Errorf("the link is replaced: %v", info)
	}

	file := filepath.Join(root, "file")
	os.WriteFile(file, nil, 0o600)
	if err := MkdirPrivate(file); err == nil {
		t.Error("a file taken for a dir")
	}
}

// A save makes the backups dir private, and the dir of those (`backups/`) too, where they were there already.
func TestSaveTextTightensBackups(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "local.md")
	parent := filepath.Join(dir, "backups")
	backups := filepath.Join(parent, "local.md")
	if err := os.MkdirAll(backups, 0o755); err != nil {
		t.Fatal(err)
	}
	loose(t, parent, backups)
	at := time.Date(2026, 12, 10, 12, 0, 0, 0, time.UTC)
	if _, err := SaveText(path, backups, "", []byte("one\n"), at); err != nil {
		t.Fatal(err)
	}
	if _, err := SaveText(path, backups, Rev([]byte("one\n")), []byte("two\n"), at.Add(time.Second)); err != nil {
		t.Fatal(err)
	}
	if modeOf(t, parent) != 0o700 || modeOf(t, backups) != 0o700 {
		t.Errorf("backups/ %v, backups/local.md/ %v", modeOf(t, parent), modeOf(t, backups))
	}
}

// WriteIn makes the dir it goes in private where it was there already (a Desk's state/).
func TestWriteInTightensDir(t *testing.T) {
	state := filepath.Join(t.TempDir(), "state")
	if err := os.Mkdir(state, 0o755); err != nil {
		t.Fatal(err)
	}
	loose(t, state)
	if err := WriteIn(filepath.Join(state, "todos.json"), []byte("[]")); err != nil || modeOf(t, state) != 0o700 {
		t.Errorf("%v, state/ %v", err, modeOf(t, state))
	}
}
