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

	"github.com/y011d4/herdr-yoicks/internal/desk"
	"github.com/y011d4/herdr-yoicks/internal/fsx"
	"github.com/y011d4/herdr-yoicks/internal/model"
)

// rulesOf is GET …/rules.
func (b *hlBridge) rulesOf(t *testing.T) desk.RulesView {
	t.Helper()
	status, body, _ := b.do(t, "GET", "/api/orchestrators/"+b.name+"/rules", b.token, nil)
	var v desk.RulesView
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

// The rules route names its file by a configured orchestrator, never a path; internal/desk reads and saves it, a conflict
// answered with what is there now, its other refusals as they are.
func TestRulesRoute(t *testing.T) {
	b := startHeadless(t, t.TempDir(), nil, nil)
	local := filepath.Join(b.srv.headless[b.name].def.Dir, "local.md")
	path := "/api/orchestrators/" + b.name + "/rules"
	// before any start the bridge hasn't written its dir here (Serve does): no file, rev ""
	if v := b.rulesOf(t); v.Local != "" || v.Rev != "" || !v.Editable || v.Builtin != "rules" {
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
		`{"text":"a\u0000b","baseRev":""}`: 400, `{"text":"` + strings.Repeat("\\u0000", desk.MaxRules+200) + `","baseRev":""}`: 413} {
		if status, out, _ := b.do(t, "PUT", path, b.token, []byte(body)); status != want {
			t.Errorf("%.40s: %d %s", body, status, out)
		}
	}
	status, out := b.saveRules(t, "answer in Japanese\r\n", "")
	if status != 200 || out != `{"ok":true,"rev":"`+fsx.Rev([]byte("answer in Japanese\n"))+`"}` {
		t.Fatalf("save: %d %s", status, out)
	}
	os.WriteFile(local, []byte("the PC's\n"), 0o644)
	status, out = b.saveRules(t, "the phone's\n", fsx.Rev([]byte("answer in Japanese\n")))
	var conflict rulesConflict
	json.Unmarshal([]byte(out), &conflict)
	if status != 409 || conflict.Error.Code != "conflict" || conflict.Local != "the PC's\n" || conflict.Rev != fsx.Rev([]byte("the PC's\n")) {
		t.Fatalf("conflict: %d %s", status, out)
	}
	os.Remove(local) // deleted meanwhile: a conflict with nothing there (rev ""), which a save can name
	if status, out = b.saveRules(t, "again\n", conflict.Rev); status != 409 || !strings.Contains(out, `"local":"","rev":""`) {
		t.Fatalf("gone: %d %s", status, out)
	}
	os.Symlink(filepath.Join(b.home, "nowhere"), local)
	if status, out = b.saveRules(t, "new\n", ""); status != 409 || !strings.Contains(out, "not_editable") {
		t.Errorf("a save over a link: %d %s", status, out)
	}
	if os.Getuid() != 0 { // a dir that can't be read (root reads it all the same)
		os.Chmod(filepath.Dir(local), 0)
		if status, body, _ := b.do(t, "GET", path, b.token, nil); status != 500 || !strings.Contains(body, "could not read local.md") {
			t.Errorf("unreadable: %d %s", status, body)
		}
		os.Chmod(filepath.Dir(local), 0o700)
	}
}

func TestHeadlessReload(t *testing.T) {
	b := startHeadless(t, t.TempDir(), nil, nil)
	h := b.srv.headless[b.name]
	stale := func(v model.OrchestratorView) bool { return v.Headless.RulesStale }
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
	v := b.waitFor(t, "its child back", func(v model.OrchestratorView) bool { return v.PaneID != nil && v.Headless.Status == "idle" })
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
	b.waitFor(t, "hi's turn", func(v model.OrchestratorView) bool {
		return v.Headless.CompletionSeq == seq+1 && v.Headless.Status == "done"
	})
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
