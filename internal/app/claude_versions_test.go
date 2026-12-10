package app

import (
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/y011d4/herdr-yoicks/internal/account"
	"github.com/y011d4/herdr-yoicks/internal/desk"
	"github.com/y011d4/herdr-yoicks/internal/model"
	"github.com/y011d4/herdr-yoicks/internal/transcript"
	"github.com/y011d4/herdr-yoicks/tools/fakeherdr"
)

// newestSupported is the newest listed version: what a test's Claude Code says it is when no warning should come.
func newestSupported() string { return supportedVersions[len(supportedVersions)-1] }

// withoutVersion runs the rest of the test on the list without v (as a list update drops it).
func withoutVersion(t *testing.T, v string) {
	t.Helper()
	old := supportedVersions
	supportedVersions = slices.DeleteFunc(slices.Clone(old), func(s string) bool { return s == v })
	t.Cleanup(func() { supportedVersions = old })
}

func TestParseVersions(t *testing.T) {
	// the embedded file: at least the last 10 published, oldest first, each once
	if n := len(supportedVersions); n < 10 || !slices.IsSortedFunc(supportedVersions, func(a, b string) int {
		if atLeast(a, b) {
			return 1
		}
		return -1
	}) {
		t.Errorf("claude-versions.txt: %v", supportedVersions)
	}
	got, err := parseVersions("# a comment\n2.1.340\n\n2.1.9\n2.1.10\n2.1.340\n")
	if err != nil || !slices.Equal(got, []string{"2.1.9", "2.1.10", "2.1.340"}) { // by number, not as text; once each
		t.Errorf("parse: %v %v", got, err)
	}
	for _, bad := range []string{"", "# only a comment\n", "2.1.340 \n", "2.1.340 # a note\n", " 2.1.340\n", "v2.1.340\n", "2.1\n", "2.1.340-beta\n"} {
		if got, err := parseVersions(bad); err == nil {
			t.Errorf("%q: %v, no error", bad, got)
		}
	}
}

func TestVersionStanding(t *testing.T) {
	list := []string{"2.1.331", "2.1.332", "2.1.337", "2.1.339"}
	for v, want := range map[string]string{
		"2.1.331": "", "2.1.339": "", // listed
		"2.1.340": "newer", "2.2.0": "newer", "3.0.0": "newer", "2.1.3390": "newer",
		"2.1.330": "older", "2.0.999": "older", "1.0.0": "older",
		"2.1.338": "unlisted", "2.1.333": "unlisted", // between: not published, or never passed the matrix
		"": "unlisted", "0.0.0-e2e": "unlisted", "2.1": "unlisted",
	} {
		if got := versionStanding(v, list); got != want {
			t.Errorf("%q: %q, want %q", v, got, want)
		}
	}
}

// A Desk's warning words newer and older apart, with the range and the last check; a listed version has none, and one
// the list drops has one.
func TestVersionWarning(t *testing.T) {
	newest, oldest, r := newestSupported(), supportedVersions[0], supportedRange()
	if !strings.HasPrefix(r, oldest+"–") || !strings.HasSuffix(r, "–"+newest) {
		t.Errorf("range %q", r)
	}
	check := &model.ClaudeCheck{At: time.Date(2026, 12, 10, 9, 0, 0, 0, time.Local).UnixMilli(), Version: "2.1.330", OK: false, Failed: []string{"resume"}}
	for v, want := range map[string]string{
		newest:      "",
		oldest:      "",
		"99.0.0":    "Claude Code 99.0.0 is newer than the tested versions (" + r + "): not checked with yoicks yet; it keeps running; no check has run (scripts/claude-canary.sh)",
		"1.0.0":     "Claude Code 1.0.0 is older than the supported versions (" + r + "): update it; it keeps running; no check has run (scripts/claude-canary.sh)",
		"0.0.0-e2e": "Claude Code 0.0.0-e2e isn't among the supported versions (" + r + "); it keeps running; no check has run (scripts/claude-canary.sh)",
	} {
		if got := versionWarning(v, nil); got != want {
			t.Errorf("%q: %q, want %q", v, got, want)
		}
	}
	if got := versionWarning("1.0.0", check); !strings.HasSuffix(got, "; it keeps running; the last check failed on 2026-12-10 09:00 (2.1.330: resume)") {
		t.Errorf("with a check: %q", got)
	}
	withoutVersion(t, newest)
	if got := versionWarning(newest, nil); !strings.HasPrefix(got, "Claude Code "+newest+" is newer than the tested versions (") {
		t.Errorf("dropped from the list: %q", got)
	}
}

// The workers' warning names each one outside the list with its version, newer and older worded apart; none for none.
func TestWorkerVersionWarning(t *testing.T) {
	newest := newestSupported()
	if got := workerVersionWarning(nil); got != "" {
		t.Errorf("none: %q", got)
	}
	if got := workerVersionWarning([][2]string{{"w1", newest}, {"w2", supportedVersions[0]}}); got != "" {
		t.Errorf("all listed: %q", got)
	}
	want := "Workers on Claude Code outside the supported versions (" + supportedRange() + "): w2 1.0.0 (older: update it), w3 99.0.0 (newer: not tested yet), " +
		"pane p4 0.0.0-x (not among them); they keep running"
	if got := workerVersionWarning([][2]string{{"w1", newest}, {"w2", "1.0.0"}, {"w3", "99.0.0"}, {"pane p4", "0.0.0-x"}}); got != want {
		t.Errorf("got  %q\nwant %q", got, want)
	}
	withoutVersion(t, newest)
	if got := workerVersionWarning([][2]string{{"w1", newest}}); !strings.HasSuffix(got, ": w1 "+newest+" (newer: not tested yet); they keep running") {
		t.Errorf("dropped from the list: %q", got)
	}
}

// The minute's look at the workers: one on a Claude Code version outside the list is a warning on its account's Desk (a
// stopped one too), named with its version, by its transcript's newest reply; never alerted, kept across the Desk's
// start or Clear; gone once every worker is on a listed version, back when the list drops one.
func TestWorkerVersionCheck(t *testing.T) {
	config := t.TempDir()
	acct := account.ForConfigDir(config, "")
	write := func(session, version string) { // a reply of that version, its newest line
		dir := filepath.Join(acct, transcript.Slug("/work/"+session))
		os.MkdirAll(dir, 0o700)
		f, _ := os.OpenFile(filepath.Join(dir, session+".jsonl"), os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600)
		fmt.Fprintf(f, `{"type":"assistant","version":%q,"message":{"model":"claude-haiku-5-5","role":"assistant","content":[]}}`+"\n", version)
		f.Close()
	}
	write("5e55-8", "1.0.0")
	write("5e55-9", "99.0.0")
	def := desk.OrchestratorDef{Name: "h1", Env: map[string]string{"CLAUDE_CONFIG_DIR": config}}
	b := startBridge(t, desk.Config{Orchestrators: []desk.OrchestratorDef{def.In(t.TempDir())}}, nil, func(s *server) {
		s.accounts = account.NewPaneCache(func(string) (string, error) { return acct, nil }, s.broadcastState, time.Minute, time.Now)
	})
	for _, n := range []string{"8", "9"} { // p1 and p2, the world's own, have no session: never read
		b.world.Add(fakeherdr.Pane{ID: "p" + n, Tab: "t" + n, Workspace: "w1", Agent: "claude", Status: "idle", Name: "w" + n, Cwd: "/work/5e55-" + n, Session: "5e55-" + n})
	}
	b.srv.client.Refresh()
	waitUntil(t, 5*time.Second, "both workers have a session, a name and an account (agent.list's, the cache's)", func() bool {
		st, a := b.srv.state(), b.srv.accounts.Accounts()
		for _, id := range []string{"p8", "p9"} {
			if p := st.Pane(id); p == nil || p.Agent == nil || p.Agent.Session == "" || p.Agent.HerdrName == nil || a[id] == nil {
				return false
			}
		}
		return true
	})
	h := b.srv.headless["h1"]
	warning := func() model.HeadlessWarning {
		b.srv.checkWorkerVersions()
		v, _ := h.view()
		if i := slices.IndexFunc(v.Warnings, func(w model.HeadlessWarning) bool { return w.Kind == "worker_version" }); i >= 0 {
			return v.Warnings[i]
		}
		return model.HeadlessWarning{}
	}
	r := supportedRange()
	if w := warning(); w.Message != "Workers on Claude Code outside the supported versions ("+r+"): w8 1.0.0 (older: update it), w9 99.0.0 (newer: not tested yet); they keep running" ||
		w.Since == 0 || len(w.Actions) != 0 {
		t.Fatalf("warning %+v", w)
	}
	h.mu.Lock()
	h.resetLocked() // a Start's or a Clear's
	h.mu.Unlock()
	if v, _ := h.view(); len(v.Warnings) != 1 {
		t.Errorf("after a reset: %+v", v.Warnings)
	}
	write("5e55-9", newestSupported()) // updated and resumed
	if w := warning(); !strings.HasSuffix(w.Message, ": w8 1.0.0 (older: update it); they keep running") {
		t.Errorf("one left: %+v", w)
	}
	write("5e55-8", supportedVersions[0])
	if w := warning(); w.Kind != "" {
		t.Errorf("all listed: %+v", w)
	}
	dropped := newestSupported()
	withoutVersion(t, dropped)
	if w := warning(); !strings.HasSuffix(w.Message, ": w9 "+dropped+" (newer: not tested yet); they keep running") {
		t.Errorf("dropped from the list: %+v", w)
	}
	b.srv.bg.Wait()
	if n := b.world.Notifications(); len(n) != 0 {
		t.Errorf("alerted: %v", n)
	}
}
