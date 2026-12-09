package bridge

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/y011d4/herdr-yoicks/internal/fsx"
)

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
	if status != 200 || out != `{"ok":true,"rev":"`+fsx.Rev([]byte(want))+`"}` {
		t.Fatalf("save: %d %s", status, out)
	}
	if got, _ := os.ReadFile(local); string(got) != want {
		t.Fatalf("local.md: %q", got)
	}
	if v = b.rulesOf(t); v.Local != want || v.Rev != fsx.Rev([]byte(want)) {
		t.Fatalf("after a save: %+v", v)
	}

	// edited on the PC meanwhile: 409 with what is there, and nothing written
	os.WriteFile(local, []byte("the PC's\n"), 0o644)
	status, out = b.saveRules(t, "the phone's\n", v.Rev)
	var conflict rulesConflict
	json.Unmarshal([]byte(out), &conflict)
	if status != 409 || conflict.Error.Code != "conflict" || conflict.Local != "the PC's\n" || conflict.Rev != fsx.Rev([]byte("the PC's\n")) {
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
	status, out = b.saveRules(t, "again\n", fsx.Rev([]byte("the phone's\n")))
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
