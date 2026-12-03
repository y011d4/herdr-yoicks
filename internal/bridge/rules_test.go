package bridge

import (
	"encoding/json"
	"errors"
	"fmt"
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
	if content, rev, err := readText(path); content != nil || rev != "" || err != nil {
		t.Fatalf("missing: %q %q %v", content, rev, err)
	}
	if _, err := saveText(path, backups, textRev([]byte("x")), []byte("a\n"), at); !errors.Is(err, errChanged) {
		t.Fatalf("a save over a file that is gone: %v", err)
	}
	if _, err := saveText(path, backups, "", []byte("one\n"), at); err != nil || read() != "one\n" || len(kept()) != 0 {
		t.Fatalf("the first save: %v %q %v", err, read(), kept())
	}
	if info, _ := os.Stat(path); info.Mode().Perm() != 0o600 {
		t.Errorf("a new file's mode: %v", info.Mode())
	}

	// a save of what the editor read replaces it and keeps what it replaced; a looser file comes out
	// 0600 (a config.json made by hand, holding a Desk's secrets)
	os.Chmod(path, 0o644)
	if _, err := saveText(path, backups, textRev([]byte("one\n")), []byte("two\n"), at.Add(time.Second)); err != nil || read() != "two\n" {
		t.Fatalf("save: %v %q", err, read())
	}
	if info, _ := os.Stat(path); info.Mode().Perm() != 0o600 {
		t.Errorf("the mode after a save: %v", info.Mode())
	}
	// named by the time, then by what it holds
	first := "20261129T120001.000Z-" + textRev([]byte("one\n"))[:8]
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
	current, err := saveText(path, backups, textRev([]byte("two\n")), []byte("mine\n"), at.Add(2*time.Second))
	if !errors.Is(err, errChanged) || string(current) != "theirs\n" || read() != "theirs\n" || len(kept()) != 1 {
		t.Fatalf("conflict: %v %q %q %v", err, current, read(), kept())
	}
	// the same text again: nothing to keep
	if _, err := saveText(path, backups, textRev([]byte("theirs\n")), []byte("theirs\n"), at.Add(3*time.Second)); err != nil || len(kept()) != 1 {
		t.Fatalf("unchanged: %v %v", err, kept())
	}

	// two saves within one millisecond keep both of what they replaced
	for _, next := range []string{"quick one\n", "quick two\n"} {
		before := read()
		if _, err := saveText(path, backups, textRev([]byte(before)), []byte(next), at.Add(4*time.Second)); err != nil {
			t.Fatal(err)
		}
	}
	if names := kept(); len(names) != 3 || !strings.HasPrefix(names[1], "20261129T120004.000Z-") || !strings.HasPrefix(names[2], "20261129T120004.000Z-") {
		t.Fatalf("two in one millisecond: %v", names)
	}
	// a save that can't replace the file (its directory takes no new file) leaves no backup of it behind
	if os.Getuid() != 0 {
		os.Chmod(dir, 0o500)
		if _, err := saveText(path, backups, textRev([]byte(read())), []byte("never\n"), at.Add(5*time.Second)); err == nil {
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
		if _, err := saveText(path, backups, textRev([]byte(text)), []byte(next), at.Add(time.Duration(10+i)*time.Second)); err != nil {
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
	if content, rev, err := readText(link); content != nil || rev != "" || !errors.Is(err, errNotRegular) {
		t.Errorf("a symlink is read: %q %q %v", content, rev, err)
	}
	for _, rev := range []string{"", textRev([]byte("linked\n"))} {
		if _, err := saveText(link, backups, rev, []byte("new\n"), at); !errors.Is(err, errNotRegular) {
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
		if content, rev, err := readText(p); content != nil || rev != "" || !errors.Is(err, errNotRegular) {
			t.Errorf("%s: %q %q %v", filepath.Base(p), content, rev, err)
		}
		if _, err := saveText(p, backups, "", []byte("new\n"), at); !errors.Is(err, errNotRegular) {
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
	current, err = saveText(fresh, backups, "", []byte("mine\n"), at)
	saveLooked = func() {}
	if b, _ := os.ReadFile(fresh); !errors.Is(err, errChanged) || string(current) != "theirs\n" || string(b) != "theirs\n" {
		t.Errorf("a first save over a file made in that instant: %q %v, the file %q", current, err, b)
	}
	if current, err := saveText(fresh, backups, "", []byte("mine\n"), at); !errors.Is(err, errChanged) || string(current) != "theirs\n" {
		t.Errorf("a first save over a file made before it: %q %v", current, err)
	}
	// a stale save is told so even where nothing can be written (the look comes before the temporary file)
	if os.Getuid() != 0 {
		os.Chmod(dir, 0o500)
		if current, err := saveText(fresh, backups, "", []byte("mine\n"), at); !errors.Is(err, errChanged) || string(current) != "theirs\n" {
			t.Errorf("a stale save into a read-only directory: %q %v", current, err)
		}
		os.Chmod(dir, 0o700)
	}
	if entries, _ := os.ReadDir(dir); slices.ContainsFunc(entries, func(e os.DirEntry) bool { return strings.HasPrefix(e.Name(), ".") }) {
		t.Errorf("a temporary file is left: %v", entries)
	}
}

func TestEnsureOrchestratorDirLeavesLocalRules(t *testing.T) {
	def := OrchestratorDef{Name: "h1", Label: "H1", Dir: filepath.Join(t.TempDir(), "h1")}
	local := filepath.Join(def.Dir, "local.md")
	if err := ensureOrchestratorDir(def, "rules"); err != nil {
		t.Fatal(err)
	}
	if b, _ := os.ReadFile(local); string(b) != localTemplate {
		t.Fatalf("the first time: %q", b)
	}
	os.WriteFile(local, []byte("mine\n"), 0o644)
	if err := ensureOrchestratorDir(def, "rules"); err != nil {
		t.Fatal(err)
	}
	if b, _ := os.ReadFile(local); string(b) != "mine\n" {
		t.Errorf("the user's local.md was written over: %q", b)
	}
	// a link to nothing is the user's too: nothing is written through it
	os.Remove(local)
	os.Symlink(filepath.Join(def.Dir, "elsewhere.md"), local)
	if err := ensureOrchestratorDir(def, "rules"); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(def.Dir, "elsewhere.md")); err == nil {
		t.Error("the template was written through a dangling link")
	}
}

func TestLocalRulesText(t *testing.T) {
	for in, want := range map[string]string{"": "", "a": "a\n", "a\n": "a\n", "a\r\nb\r\n": "a\nb\n", "日本語\n\n": "日本語\n\n"} {
		if got, err := localRulesText(in); got != want || err != nil {
			t.Errorf("%q: %q %v", in, got, err)
		}
	}
	// the limit is on the text as stored: one byte short of it without its final newline still fits
	for _, in := range []string{"a\x00b", "\xff\xfe", strings.Repeat("x", maxLocalRules+1), strings.Repeat("x", maxLocalRules)} {
		if _, err := localRulesText(in); err == nil {
			t.Errorf("%.20q: no error", in)
		}
	}
	for _, in := range []string{strings.Repeat("x", maxLocalRules-1), strings.Repeat("x", maxLocalRules-1) + "\n"} {
		if got, err := localRulesText(in); err != nil || len(got) != maxLocalRules {
			t.Errorf("at the limit: %d bytes, %v", len(got), err)
		}
	}
}

// rulesOf is GET …/rules.
func (b *hlBridge) rulesOf(t *testing.T) RulesView {
	t.Helper()
	status, body, _ := b.do(t, "GET", "/api/orchestrators/"+b.name+"/rules", b.token, nil)
	var v RulesView
	if err := json.Unmarshal([]byte(body), &v); status != 200 || err != nil {
		t.Fatalf("rules: %d %s %v", status, body, err)
	}
	return v
}

func (b *hlBridge) saveRules(t *testing.T, text, baseRev string) (int, string) {
	t.Helper()
	body, _ := json.Marshal(map[string]string{"text": text, "baseRev": baseRev})
	status, out, _ := b.do(t, "PUT", "/api/orchestrators/"+b.name+"/rules", b.token, body)
	return status, out
}

func TestRulesRoute(t *testing.T) {
	stateDir := t.TempDir()
	b := startHeadless(t, stateDir, nil, nil)
	local := filepath.Join(b.srv.headless[b.name].def.Dir, "local.md")
	path := "/api/orchestrators/" + b.name + "/rules"

	// before any start the bridge hasn't written its dir here (Serve does): no file, rev ""
	v := b.rulesOf(t)
	if v.Local != "" || v.Rev != "" || !v.Editable || v.Builtin != "rules" {
		t.Fatalf("no file yet: %+v", v)
	}
	if status, _, _ := b.do(t, "GET", path, "", nil); status != 401 {
		t.Errorf("without the token: %d", status)
	}
	for _, p := range []string{"/api/orchestrators/nope/rules", "/api/orchestrators/..%2F..%2Fetc/rules", "/api/orchestrators/%ff/rules"} {
		if status, body, _ := b.do(t, "GET", p, b.token, nil); status != 404 {
			t.Errorf("%s: %d %s", p, status, body)
		}
		if status, body, _ := b.do(t, "PUT", p, b.token, []byte(`{"text":"x","baseRev":""}`)); status != 404 {
			t.Errorf("PUT %s: %d %s", p, status, body)
		}
	}
	for body, want := range map[string]int{`{"text":"x"}`: 400, `{"baseRev":""}`: 400, `{"text":7,"baseRev":""}`: 400, `[]`: 400,
		`{"text":"a\u0000b","baseRev":""}`: 400, `{"text":"` + strings.Repeat("x", maxLocalRules+1) + `","baseRev":""}`: 400} {
		if status, out, _ := b.do(t, "PUT", path, b.token, []byte(body)); status != want {
			t.Errorf("%.40s: %d %s", body, status, out)
		}
	}
	if _, err := os.Stat(local); err == nil {
		t.Fatal("a refused save wrote the file")
	}

	// the first save makes it; the next names what it read
	status, out := b.saveRules(t, "answer in Japanese\r\n- repo o/r", "")
	want := "answer in Japanese\n- repo o/r\n"
	if status != 200 || out != `{"ok":true,"rev":"`+textRev([]byte(want))+`"}` {
		t.Fatalf("save: %d %s", status, out)
	}
	if got, _ := os.ReadFile(local); string(got) != want {
		t.Fatalf("local.md: %q", got)
	}
	if v = b.rulesOf(t); v.Local != want || v.Rev != textRev([]byte(want)) {
		t.Fatalf("after a save: %+v", v)
	}

	// edited on the PC meanwhile: 409 with what is there, and nothing written
	os.WriteFile(local, []byte("the PC's\n"), 0o644)
	status, out = b.saveRules(t, "the phone's\n", v.Rev)
	var conflict rulesConflict
	json.Unmarshal([]byte(out), &conflict)
	if status != 409 || conflict.Error.Code != "conflict" || conflict.Local != "the PC's\n" || conflict.Rev != textRev([]byte("the PC's\n")) {
		t.Fatalf("conflict: %d %s", status, out)
	}
	if got, _ := os.ReadFile(local); string(got) != "the PC's\n" {
		t.Fatalf("a conflict wrote: %q", got)
	}
	// with its rev it goes through, and what it replaced is kept in its Desk's backups/
	if status, out = b.saveRules(t, "the phone's\n", conflict.Rev); status != 200 {
		t.Fatalf("over it: %d %s", status, out)
	}
	backups, _ := os.ReadDir(filepath.Join(b.srv.headless[b.name].def.Desk, "backups", "local.md"))
	if len(backups) != 1 {
		t.Fatalf("backups: %v", backups)
	}
	if kept, _ := os.ReadFile(filepath.Join(b.srv.headless[b.name].def.Desk, "backups", "local.md", backups[0].Name())); string(kept) != "the PC's\n" {
		t.Errorf("the backup: %q", kept)
	}
	// deleted meanwhile: a conflict with nothing there (rev ""), which a save can name
	os.Remove(local)
	status, out = b.saveRules(t, "again\n", textRev([]byte("the phone's\n")))
	json.Unmarshal([]byte(out), &conflict)
	if status != 409 || conflict.Local != "" || conflict.Rev != "" {
		t.Fatalf("gone: %d %s", status, out)
	}

	// a link to nothing, a directory: shown as not editable, never a 500
	os.Symlink(filepath.Join(b.home, "nowhere"), local)
	if v = b.rulesOf(t); v.Local != "" || v.Rev != "" || v.Editable {
		t.Fatalf("a dangling link: %+v", v)
	}
	if status, out = b.saveRules(t, "new\n", ""); status != 409 || !strings.Contains(out, "not_editable") {
		t.Fatalf("a save over a dangling link: %d %s", status, out)
	}
	os.Remove(local)

	// a symlink is neither read nor replaced: the route reads its one file, never what a link points at
	target := filepath.Join(b.home, "dotfiles.md")
	os.WriteFile(target, []byte("linked\n"), 0o644)
	if err := os.Symlink(target, local); err != nil {
		t.Fatal(err)
	}
	if v = b.rulesOf(t); v.Local != "" || v.Rev != "" || v.Editable {
		t.Fatalf("a symlink: %+v", v)
	}
	if status, out = b.saveRules(t, "new\n", v.Rev); status != 409 || !strings.Contains(out, "not_editable") {
		t.Fatalf("a save over a symlink: %d %s", status, out)
	}
	if got, _ := os.ReadFile(target); string(got) != "linked\n" {
		t.Errorf("the symlink's target: %q", got)
	}
}

func TestHeadlessReload(t *testing.T) {
	b := startHeadless(t, t.TempDir(), nil, nil)
	h := b.srv.headless[b.name]
	stale := func(v OrchestratorView) bool { return v.Headless.RulesStale }
	if status, body := b.post(t, "reload", ""); status != 409 || !strings.Contains(body, "not_running") {
		t.Fatalf("stopped: %d %s", status, body)
	}
	b.start(t)
	if v := b.waitStatus(t, "idle"); stale(v) {
		t.Fatal("stale at its start")
	}
	rules := b.rulesOf(t) // the start wrote local.md (its template)
	if !strings.Contains(rules.Local, "This orchestrator's own rules") {
		t.Fatalf("local.md: %q", rules.Local)
	}

	// a save from the sheet: its child hasn't read it
	if status, out := b.saveRules(t, "answer in Japanese\n", rules.Rev); status != 200 {
		t.Fatalf("save: %d %s", status, out)
	}
	if v := b.view(t); !stale(v) {
		t.Fatal("not stale after a save")
	}
	// while a turn runs: refused, the child left alone
	b.send(t, "hang")
	b.waitStatus(t, "working")
	if status, body := b.post(t, "reload", ""); status != 409 || !strings.Contains(body, "busy") {
		t.Fatalf("mid-turn: %d %s", status, body)
	}
	b.release(t)
	b.waitStatus(t, "done")

	h.mu.Lock()
	gen, session := h.gen, h.sessionID
	h.mu.Unlock()
	// right at a turn's end a message queued behind it may be starting its own: the reload waits that long first
	// (wait: what is left of its quiet time as it is asked for)
	reload := func(wait time.Duration) chan string {
		answered := make(chan string, 1)
		go func() {
			status, body := b.post(t, "reload", "")
			answered <- fmt.Sprint(status, " ", body)
		}()
		b.waiting(t, "the reload's wait for quiet", wait)
		return answered
	}
	oneRun := func(when string) {
		t.Helper()
		if runs, _ := b.runs(t); len(runs) != 1 || !alive(runs[0].pid) {
			t.Fatalf("the child was ended %s: %v", when, runs)
		}
	}
	// a turn that begins during the wait is looked at again once it is over: refused, the child left alone
	answered := reload(reloadQuiet)
	b.send(t, "hang")
	b.waitStatus(t, "working")
	b.clock.Advance(reloadQuiet)
	if got := <-answered; !strings.HasPrefix(got, "409 ") || !strings.Contains(got, "busy") {
		t.Fatalf("a turn begun during the wait: %s", got)
	}
	oneRun("under a turn begun during the wait")
	b.release(t)
	b.waitStatus(t, "done")

	answered = reload(reloadQuiet)
	oneRun("before the wait was over")
	b.clock.Advance(reloadQuiet)
	if got := <-answered; got != `200 {"ok":true}` {
		t.Fatalf("reload: %s", got)
	}
	v := b.waitFor(t, "its child back", func(v OrchestratorView) bool { return v.PaneID != nil && v.Headless.Status == "idle" })
	if stale(v) {
		t.Error("stale after the reload")
	}
	var runs []procArgs
	waitUntil(t, 10*time.Second, "the second run", func() bool { runs, _ = b.runs(t); return len(runs) == 2 })
	if i := slices.Index(runs[1].argv, "--resume"); i < 0 || runs[1].argv[i+1] != session || alive(runs[0].pid) {
		t.Errorf("the second run: %v (the first alive: %v)", runs[1].argv, alive(runs[0].pid))
	}
	h.mu.Lock()
	if h.gen != gen || !h.wanted || len(h.warnings) != 0 {
		t.Errorf("after the reload: gen %d → %d, wanted %v, warnings %v", gen, h.gen, h.wanted, h.warnings)
	}
	h.mu.Unlock()

	// edited by hand: the minute's look finds it
	os.WriteFile(filepath.Join(b.srv.headless[b.name].def.Dir, "local.md"), []byte("by hand\n"), 0o644)
	if stale(b.view(t)) {
		t.Fatal("stale before a look")
	}
	h.noteRules()
	if !stale(b.view(t)) {
		t.Error("not stale after a look")
	}
	// a turn that begins and ends during the wait (a message queued behind the last, a short one): it spoke too late for
	// the reload to end its child now. Last of the reloads: what that turn still says after the clock moves (its
	// command's end, the usage it asks for) only makes it later, and no reload after it waits on it
	runs, _ = b.runs(t)
	seq := b.view(t).Headless.CompletionSeq
	answered = reload(reloadQuiet)
	b.clock.Advance(reloadQuiet / 2)
	b.send(t, "hi")
	b.waitFor(t, "hi's turn", func(v OrchestratorView) bool { return v.Headless.CompletionSeq == seq+1 && v.Headless.Status == "done" })
	b.clock.Advance(reloadQuiet / 2)
	if got := <-answered; !strings.HasPrefix(got, "409 ") || !strings.Contains(got, "only just ended") {
		t.Fatalf("a turn begun and ended during the wait: %s", got)
	}
	if again, _ := b.runs(t); len(again) != len(runs) || !alive(again[len(again)-1].pid) {
		t.Errorf("its child was ended right after a turn: %v", again)
	}
	// a stopped one has nothing unread
	if status, body := b.post(t, "stop", ""); status != 200 {
		t.Fatalf("stop: %d %s", status, body)
	}
	if v := b.waitStatus(t, "stopped"); stale(v) {
		t.Error("stale while stopped")
	}
}
