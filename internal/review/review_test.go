package review

import (
	"bufio"
	"bytes"
	"cmp"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"testing"
	"time"

	"github.com/y011d4/herdr-yoicks/internal/account"
	"github.com/y011d4/herdr-yoicks/internal/model"
	"github.com/y011d4/herdr-yoicks/tools/fakecrit"
)

func init() { fakecrit.Main() }

// logs is every test's log, a line to each message.
var logs struct {
	sync.Mutex
	bytes.Buffer
}

func TestMain(m *testing.M) {
	Logf = func(format string, a ...any) {
		logs.Lock()
		fmt.Fprintf(&logs.Buffer, format+"\n", a...)
		logs.Unlock()
	}
	os.Exit(m.Run())
}

// fake is reviews whose crit is the fake (tune: their times), served at srv as the bridge serves /crit/, and its
// FAKE_CRIT_DIR.
func fake(t *testing.T, tune func(*Reviews)) (c *Reviews, srv, dir string) {
	t.Helper()
	dir = t.TempDir()
	t.Setenv("YOICKS_TEST_FAKE_CRIT", "fg")
	t.Setenv("FAKE_CRIT_DIR", dir)
	t.Setenv("HOME", t.TempDir()) // the user's own crit config (~/.crit.config.json): none
	c = New(t.TempDir())
	c.Bin = os.Args[0]
	if tune != nil {
		tune(c)
	}
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// the caller's headers, as the app's httpapi.Secure sets them (a review has its own CSP)
		w.Header().Set("Content-Security-Policy", "the app's")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Referrer-Policy", "no-referrer")
		c.Serve(w, r, r.URL.EscapedPath())
	}))
	t.Cleanup(s.Close)
	t.Cleanup(func() { c.StopAll()() })
	return c, s.URL, dir
}

// git runs git in dir for a fixture: its output, trimmed.
func git(t *testing.T, dir string, args ...string) string {
	t.Helper()
	out, err := exec.Command("git", append([]string{"-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.com"}, args...)...).CombinedOutput()
	if err != nil {
		t.Fatalf("git %v: %v %s", args, err, out)
	}
	return strings.TrimSpace(string(out))
}

// repo is a new git checkout with no commit, its path without symlinks.
func repo(t *testing.T) string {
	dir, _ := filepath.EvalSymlinks(t.TempDir())
	git(t, dir, "init", "-q")
	return dir
}

// agentJob is the review of pane p9's agent (the default account) in dir, for Desk h1.
func agentJob(dir string) Job {
	return Job{Dir: dir, Args: []string{"--no-open"}, PaneID: "p9", Desk: "h1", Of: "the changes in " + dir}
}

// handed is a round's message, as Deliver got it.
type handed struct {
	j    Job
	text string
	turn bool
}

// deliverTo is what c's rounds hand over; take says whether it was taken.
func deliverTo(c *Reviews, take func(ctx context.Context) bool) chan handed {
	got := make(chan handed, 8)
	c.Deliver = func(ctx context.Context, j Job, text string, turn bool) bool {
		got <- handed{j, text, turn}
		return take(ctx)
	}
	return got
}

func taken(context.Context) bool { return true }

func recv(t *testing.T, got chan handed) handed {
	t.Helper()
	select {
	case h := <-got:
		return h
	case <-time.After(5 * time.Second):
		t.Fatal("nothing handed over")
		return handed{}
	}
}

func waitUntil(t *testing.T, what string, ok func() bool) {
	t.Helper()
	for end := time.Now().Add(10 * time.Second); !ok(); time.Sleep(10 * time.Millisecond) {
		if time.Now().After(end) {
			t.Fatalf("timed out waiting until %s", what)
		}
	}
}

// noRedirect is a client that shows a redirect rather than follow it.
var noRedirect = &http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}

// opened opens j's review and its page as a tab does (its one-time code for the cookie): the review, its page's path
// and cookie.
func opened(t *testing.T, c *Reviews, srv string, j Job) (rv *Review, path, ck string) {
	t.Helper()
	rv, err := c.Open(context.Background(), j)
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	path = "/crit/" + rv.ID + "/"
	link := srv + path + "?code=" + rv.Code()
	resp, err := noRedirect.Get(link)
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	cks := resp.Cookies()
	if resp.StatusCode != http.StatusSeeOther || resp.Header.Get("Location") != path || resp.Header.Get("Referrer-Policy") != "no-referrer" ||
		len(cks) != 1 || cks[0].Name != critCookie || cks[0].Path != path || !cks[0].HttpOnly || cks[0].SameSite != http.SameSiteLaxMode {
		t.Fatalf("the code's trade: %d to %q, cookie %v", resp.StatusCode, resp.Header.Get("Location"), resp.Header.Values("Set-Cookie"))
	}
	if again, _ := noRedirect.Get(link); again.StatusCode != 404 || len(again.Cookies()) != 0 { // used up
		t.Errorf("a code used again: %d %v", again.StatusCode, again.Header.Values("Set-Cookie"))
	}
	// the link loaded again by the browser that traded it (a phone's window handing it to another): it has the cookie
	for _, try := range []struct {
		ck   string
		want int
	}{{cks[0].Value, http.StatusSeeOther}, {strings.Repeat("0", len(cks[0].Value)), 404}} {
		req, _ := http.NewRequest("GET", link, nil)
		req.AddCookie(&http.Cookie{Name: critCookie, Value: try.ck})
		again, err := noRedirect.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		again.Body.Close()
		if again.StatusCode != try.want || try.want == http.StatusSeeOther && again.Header.Get("Location") != path || len(again.Cookies()) != 0 {
			t.Errorf("a code used again with a cookie (%d wanted): %d to %q %v", try.want, again.StatusCode, again.Header.Get("Location"), again.Header.Values("Set-Cookie"))
		}
	}
	return rv, path, cks[0].Value
}

// get is a request to a review's page with its cookie (ck "": none), and a bearer that never reaches crit.
func get(t *testing.T, method, url, ck string) (int, string, http.Header) {
	t.Helper()
	req, _ := http.NewRequest(method, url, nil)
	if ck != "" {
		req.AddCookie(&http.Cookie{Name: critCookie, Value: ck})
	}
	req.Header.Set("Authorization", "Bearer x")
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	out, _ := io.ReadAll(res.Body)
	return res.StatusCode, string(out), res.Header
}

// fakeFile is a file the fake crit wrote: its content ("": none).
func fakeFile(dir, name string) string {
	b, _ := os.ReadFile(filepath.Join(dir, name))
	return string(b)
}

// critRuns is each run of the fake crit's client: its args.
func critRuns(dir string) []string {
	if s := strings.TrimSpace(fakeFile(dir, "runs")); s != "" {
		return strings.Split(s, "\n")
	}
	return nil
}

// critCycles is how many clients have waited for a Finish Review.
func critCycles(dir string) int { return len(fakeFile(dir, "cycles")) }

func stopped(dir string) func() bool {
	return func() bool { _, err := os.Stat(filepath.Join(dir, "shutdown")); return err == nil }
}

// A review: its start logged, crit run as configured, its page served to its cookie alone (crit's own scripts only, its
// API's dangerous routes refused), then its rounds: comments to the agent and a next round in the same daemon, until an
// Approve, the go-ahead to push the checkout's branch, ends it.
func TestReview(t *testing.T) {
	c, srv, dir := fake(t, nil)
	r := repo(t)
	git(t, r, "symbolic-ref", "HEAD", "refs/heads/feat") // on a branch of its own: its Approve says push it
	got := deliverTo(c, taken)
	rv, path, ck := opened(t, c, srv, agentJob(r))
	port, pid, _ := strings.Cut(fakeFile(dir, "daemon"), " ")
	logs.Lock()
	logged := logs.String()
	logs.Unlock()
	started := regexp.MustCompile(`\[crit\] (\S+) review ` + rv.ID + ` started in (.+)\n`).FindStringSubmatch(logged)
	if started == nil || started[2] != r+": session fake, port "+port+", daemon pid "+pid {
		t.Errorf("logged %q", logged)
	} else if _, err := time.Parse(time.RFC3339, started[1]); err != nil {
		t.Errorf("its time: %v", err)
	}
	// where it listens is the user's own crit's, never the checkout's .crit.config.json (crit takes a project's port over the
	// user's own): a PR's would choose it; where it keeps its reviews is crit's own choice (critOutput: no config here)
	var seen map[string]any
	json.Unmarshal([]byte(fakeFile(dir, "seen.json")), &seen)
	if seen["cwd"] != r || fmt.Sprint(seen["args"]) != "[--no-open]" || seen["CRIT_SHARE_URL"] != "" || seen["CRIT_PUBLIC_URL"] != "" ||
		seen["CRIT_HOST"] != "127.0.0.1" || seen["CRIT_PORT"] != "0" || seen["CRIT_NO_UPDATE_CHECK"] != "1" || seen["CLAUDE_CONFIG_DIR"] != nil {
		t.Errorf("crit ran as %v", seen)
	}

	for _, other := range []string{"", "0123456789abcdef0123456789abcdef"} {
		if code, _, _ := get(t, "GET", srv+path, other); code != 404 {
			t.Errorf("the page with cookie %q: %d", other, code)
		}
	}
	code, page, h := get(t, "GET", srv+path, ck)
	if code != 200 || !strings.Contains(page, "<head>"+critShim+critHeadBar+"<title>") {
		t.Errorf("the page: %d %s", code, page)
	}
	// an image it shows from another site (a PR's markdown) isn't told the page's address
	if got := h.Values("Referrer-Policy"); len(got) != 1 || got[0] != "no-referrer" {
		t.Errorf("the page's Referrer-Policy: %q", got)
	}
	// its policy: only crit's own scripts run (its files; its inline ones and the shim, by hash)
	sum := func(s string) string {
		x := sha256.Sum256([]byte(s))
		return "'sha256-" + base64.StdEncoding.EncodeToString(x[:]) + "'"
	}
	script := func(s string) string { return sum(strings.TrimSuffix(strings.TrimPrefix(s, "<script>"), "</script>")) }
	csp := strings.Join(h.Values("Content-Security-Policy"), " / ")
	if n := len(h.Values("Content-Security-Policy")); n != 1 { // the caller's is taken off
		t.Errorf("the page has %d CSPs: %q", n, csp)
	}
	for _, want := range []string{"script-src 'self' 'wasm-unsafe-eval' " + script(critShim) + " " + script(critHeadBar) + " " + sum("var boot = 1;") + ";",
		"object-src 'none'", "base-uri 'none'", "frame-ancestors 'self'"} {
		if !strings.Contains(csp, want) {
			t.Errorf("the page's policy %q lacks %q", csp, want)
		}
	}
	// its images: crit's own, and GitHub's (both ends of its redirects: a blob's ?raw=true, an attachment), no other site's
	var img []string
	n := 0
	for _, d := range strings.Split(csp, ";") {
		if f := strings.Fields(d); len(f) > 0 && strings.EqualFold(f[0], "img-src") {
			img, n = f[1:], n+1
		}
	}
	if n != 1 { // a browser takes the first and ignores the rest
		t.Errorf("the page's policy has %d img-src, want one: %q", n, csp)
	}
	shows := func(u string) bool { // CSP's matching of an https URL against img's scheme and host sources
		host, _, _ := strings.Cut(strings.TrimPrefix(u, "https://"), "/")
		return slices.ContainsFunc(img, func(s string) bool {
			h, ok := strings.CutPrefix(s, "https://")
			return s == "https:" || ok && (h == host || strings.HasPrefix(h, "*.") && strings.HasSuffix(host, h[1:]))
		})
	}
	for u, want := range map[string]bool{
		"https://github.com/o/r/blob/0123abc/shot.png?raw=true":           true,
		"https://raw.githubusercontent.com/o/r/0123abc/shot.png":          true,
		"https://github.com/user-attachments/assets/0123":                 true,
		"https://private-user-images.githubusercontent.com/1/2.png?jwt=x": true,
		"https://img.shields.io/badge/x-y-green.svg":                      false,
		"https://example.com/pixel.gif":                                   false,
		"https://githubusercontent.com.example.com/x.png":                 false,
	} {
		if shows(u) != want {
			t.Errorf("img-src %q shows %s: %v, want %v", img, u, !want, want)
		}
	}
	// and nothing else (a *, another scheme): crit's own ('self', data:, blob:) and GitHub's, in any order
	if got := slices.Sorted(slices.Values(img)); !slices.Equal(got, []string{"'self'", "blob:", "data:", "https://*.githubusercontent.com", "https://github.com"}) {
		t.Errorf("img-src %q, want crit's own and GitHub's alone", img)
	}
	// crit's own script stays one; a repository's file is never a script here, and opened as a page runs none
	for p, want := range map[string][2]string{
		"app.js":          {"text/javascript; charset=utf-8", ""},
		"files/x.js":      {"text/plain; charset=utf-8", "sandbox"},
		"files/page.html": {"text/html; charset=utf-8", "sandbox"},
		"files/x.es":      {"text/plain; charset=utf-8", "sandbox"},
	} {
		_, _, h := get(t, "GET", srv+path+p, ck)
		one := func(k string) string { return strings.Join(h.Values(k), " / ") }
		if got := [2]string{h.Get("Content-Type"), one("Content-Security-Policy")}; got != want || one("X-Content-Type-Options") != "nosniff" ||
			one("Referrer-Policy") != "no-referrer" {
			t.Errorf("%s: %q (nosniff %q, Referrer-Policy %q), want %q", p, got, one("X-Content-Type-Options"), one("Referrer-Policy"), want)
		}
	}
	// an agent's own checkout: no commit for the page's bar (it shows the working tree)
	if code, out, h := get(t, "GET", srv+path+".yoicks/head", ck); code != 200 || out != `{"ok":true,"shown":"","latest":""}` || h.Get("Content-Type") != "application/json" ||
		strings.Join(h.Values("Content-Security-Policy"), " / ") != "sandbox" {
		t.Errorf("its head: %d %s", code, out)
	}
	code, out, _ := get(t, "GET", srv+path+"api/echo?x=1", ck)
	var echo map[string]string
	json.Unmarshal([]byte(out), &echo)
	if code != 200 || !strings.HasPrefix(echo["host"], "127.0.0.1:") || echo["path"] != "/api/echo" || echo["query"] != "x=1" || echo["cookie"] != "" || echo["auth"] != "" {
		t.Errorf("crit got %d %v", code, echo)
	}
	for _, p := range []string{"api/share", "api/share-url", "api/auth/orgs", "api/shutdown", "api/%73hare", "api/x/../share", "api//auth/x"} {
		if code, _, _ := get(t, "POST", srv+path+p, ck); code != 403 {
			t.Errorf("%s: %d", p, code)
		}
	}
	if again, _, _ := opened(t, c, srv, agentJob(r)); again != rv {
		t.Errorf("asked again: %v, not the running one", again)
	}
	if v := c.Views(); len(v) != 1 || v[0].PaneID == nil || *v[0].PaneID != "p9" || v[0].URL != nil || v[0].Desk != "h1" || v[0].Undelivered != nil {
		t.Errorf("the State's reviews: %+v", v)
	}
	if code, _, _ := get(t, "GET", srv+path+"?code=nope", ""); code != 404 {
		t.Errorf("a code that isn't one: %d", code)
	}
	old := rv.Code()
	rv.codes[old] -= critCodeTTL.Milliseconds() + 1 // its two minutes past: gone at the next code
	if rv.Code(); rv.useCode(old) {
		t.Error("a code past its time traded")
	}

	// Finish Review with comments open: they go to the agent (read while its daemon has them), and once its turn on them
	// has ended the next round's client runs (crit's next_command) in the same page: its daemon is never stopped
	waitUntil(t, "the round waits for Finish Review", func() bool { return critCycles(dir) == 1 })
	get(t, "POST", srv+path+"api/finish", ck)
	want := "My review of the changes in " + r + " in crit (yoicks sent it at Finish Review): 3 comments.\n" +
		"- overall [r_1]: overall: fine\n- f.txt:2-3 [c_1]: why B?\n  second line\n  ↳ agent: it marks\n    the header\n  ↳ reply: still?\n" +
		"- g.go [c_2]: split this file\nMake your changes in " + r + " and commit them before you answer, with the commit's hash in your " +
		"answer: the next round shows the checkout as it is then. Don't push: my Approve is the go-ahead. " +
		"Answer each in crit, not here: `crit comment --session fake "
	if h := recv(t, got); h.j.PaneID != "p9" || !h.turn || !strings.HasPrefix(h.text, want) {
		t.Errorf("told %+v:\n%s\nwant it to begin:\n%s", h.j, h.text, want)
	}
	var cs map[string]any
	json.Unmarshal([]byte(fakeFile(dir, "comments-seen.json")), &cs)
	if fmt.Sprint(cs["args"]) != "[comments --json --session fake]" || cs["cwd"] != r {
		t.Errorf("comments read as %v", cs)
	}
	waitUntil(t, "the next round waits for Finish Review", func() bool { return critCycles(dir) == 2 })
	if got := critRuns(dir); !slices.Equal(got, []string{"--no-open", "--session fake --no-open"}) {
		t.Errorf("crit ran as %q", got)
	}
	if stopped(dir)() {
		t.Error("its daemon was stopped")
	}
	if code, _, _ := get(t, "GET", srv+path, ck); code != 200 {
		t.Errorf("the page in its next round: %d", code)
	}

	// Approve: crit's client stops its daemon, the agent is told, and the review and its page are gone
	os.WriteFile(filepath.Join(dir, "approve"), nil, 0o600)
	get(t, "POST", srv+path+"api/finish", ck)
	waitUntil(t, "the review is gone", func() bool { code, _, _ := get(t, "GET", srv+path, ck); return code == 404 })
	if h := recv(t, got); h.turn || h.text != "My review of the changes in "+r+" in crit (yoicks sent it at Finish Review): approved. "+
		"That is your go-ahead, don't ask: commit anything left in "+r+", push it with `git push origin feat`, and tell me the hash you pushed. "+
		"Nothing more: no merge, no force push, no other branch or remote." {
		t.Errorf("told %q", h.text)
	}
	if v := c.Views(); len(v) != 0 || len(critRuns(dir)) != 2 {
		t.Errorf("after the Approve: %+v, crit ran as %q", v, critRuns(dir))
	}
	again, _, _ := opened(t, c, srv, agentJob(r))
	if again.ID == rv.ID {
		t.Error("a review that ended was given again")
	}
	// one review per checkout: another agent's in it is refused rather than given the running one (whose comments would go
	// to the other), until that one gives way
	other := agentJob(r)
	other.PaneID = "p10"
	if got, err := c.Open(context.Background(), other); err != ErrBusy || got != again {
		t.Errorf("another agent's: %v %v", got, err)
	}
	again.GiveWay()
	if got, err := c.Open(context.Background(), other); err != nil || !got.Started() || got.PaneID != "p10" {
		t.Errorf("after it gave way: %v %v", got, err)
	}
	if (&Review{ready: make(chan struct{})}).Started() {
		t.Error("a start in flight counted as started")
	}
}

// Stop hands nothing over (the user didn't finish it), at a start or while the agent works on a round's comments: no
// next round, its daemon stopped.
func TestStop(t *testing.T) {
	c, srv, dir := fake(t, nil)
	got := deliverTo(c, taken)
	rv, _, _ := opened(t, c, srv, agentJob(repo(t)))
	if !c.Dismiss(rv.ID) {
		t.Fatal("Stop: none")
	}
	waitUntil(t, "it is gone", func() bool { return len(c.Views()) == 0 })
	time.Sleep(200 * time.Millisecond)
	if len(got) != 0 || fakeFile(dir, "comments-seen.json") != "" {
		t.Errorf("handed over after a Stop: %d", len(got))
	}
	if c.Dismiss(rv.ID) {
		t.Error("Stop again")
	}

	c, srv, dir = fake(t, nil)
	got = deliverTo(c, func(ctx context.Context) bool { <-ctx.Done(); return true }) // a turn that doesn't end
	rv, path, ck := opened(t, c, srv, agentJob(repo(t)))
	waitUntil(t, "the round waits for Finish Review", func() bool { return critCycles(dir) == 1 })
	get(t, "POST", srv+path+"api/finish", ck)
	recv(t, got)
	c.Dismiss(rv.ID)
	waitUntil(t, "it is gone", func() bool { return len(c.Views()) == 0 })
	waitUntil(t, "the daemon is stopped", stopped(dir))
	if runs := critRuns(dir); len(runs) != 1 {
		t.Errorf("crit ran as %q", runs)
	}
	// and with the bridge
	rv, _, _ = opened(t, c, srv, agentJob(repo(t)))
	c.StopAll()()
	select {
	case <-rv.done:
	default:
		t.Fatal("crit still runs")
	}
}

// A daemon gone during the agent's turn (a crash): its page is never what answers on its port meanwhile, and the next
// round's crit restarts it from what crit stored, on a port of its own, where the review goes on.
func TestDaemonRestarts(t *testing.T) {
	c, srv, dir := fake(t, nil)
	turn, back := make(chan struct{}), make(chan struct{})
	deliverTo(c, func(context.Context) bool { turn <- struct{}{}; <-back; return true })
	rv, path, ck := opened(t, c, srv, agentJob(repo(t)))
	waitUntil(t, "the round waits for Finish Review", func() bool { return critCycles(dir) == 1 })
	get(t, "POST", srv+path+"api/finish", ck)
	<-turn
	port := crash(t, dir)
	// another listens there now: never proxied to
	var hits atomic.Int32
	ln, err := net.Listen("tcp", "127.0.0.1:"+port)
	if err != nil {
		t.Fatal(err)
	}
	other := &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		fmt.Fprint(w, "<!DOCTYPE html><html><head></head><body>other</body></html>")
	})}
	go other.Serve(ln)
	defer other.Close()
	if code, page, h := get(t, "GET", srv+path, ck); code != http.StatusServiceUnavailable || h.Get("Content-Security-Policy") != "sandbox" || hits.Load() != 0 {
		t.Errorf("its daemon gone: %d %q, CSP %q, the port's other listener reached %d times", code, page, h.Get("Content-Security-Policy"), hits.Load())
	}
	close(back)
	waitUntil(t, "crit restarts its daemon and the next round waits for Finish Review", restarted(rv, dir))
	if code, page, _ := get(t, "GET", srv+path, ck); code != 200 || !strings.Contains(page, "review") || hits.Load() != 0 {
		t.Errorf("restarted: %d %q, the old port's listener reached %d times", code, page, hits.Load())
	}
	if runs := critRuns(dir); len(runs) != 2 || runs[1] != runs[0] { // started again as it first was, not by crit's restart of the session
		t.Errorf("crit ran as %q", runs)
	}
	select {
	case <-rv.done:
		t.Error("it ended")
	default:
	}
}

// Its daemon gone mid-round (crit's client ends with 1): restarted at once, the round goes on there to its Finish.
func TestDaemonRestartsMidRound(t *testing.T) {
	c, srv, dir := fake(t, nil)
	got := deliverTo(c, taken)
	rv, path, ck := opened(t, c, srv, agentJob(repo(t)))
	waitUntil(t, "the round waits for Finish Review", func() bool { return critCycles(dir) == 1 })
	crash(t, dir)
	waitUntil(t, "crit restarts its daemon and the round waits for Finish Review", restarted(rv, dir))
	if runs := critRuns(dir); len(runs) != 2 || runs[1] != runs[0] {
		t.Errorf("crit ran as %q", runs)
	}
	if code, page, _ := get(t, "GET", srv+path, ck); code != 200 || !strings.Contains(page, "review") {
		t.Errorf("restarted: %d %q", code, page)
	}
	get(t, "POST", srv+path+"api/finish", ck)
	if h := recv(t, got); !strings.Contains(h.text, "[c_1]") || !h.turn {
		t.Errorf("handed over %+v", h)
	}
	select {
	case <-rv.done:
		t.Error("it ended")
	default:
	}
}

// Its page's scripts are the ones its crit started with: a page that comes later with others (another crit on its port,
// one changed since) runs only those it started with.
func TestPagePolicyPinned(t *testing.T) {
	c, srv, dir := fake(t, nil)
	_, path, ck := opened(t, c, srv, agentJob(repo(t)))
	os.WriteFile(filepath.Join(dir, "page"), []byte("<!DOCTYPE html><html><head></head><body><script>other()</script></body></html>"), 0o600)
	code, page, h := get(t, "GET", srv+path, ck)
	csp := h.Get("Content-Security-Policy")
	if code != 200 || !strings.Contains(page, "other()") {
		t.Fatalf("the page: %d %q", code, page)
	}
	if strings.Contains(csp, scriptHash("other()")) || !strings.Contains(csp, scriptHash("var boot = 1;")) {
		t.Errorf("the page's policy %q: not the first page's scripts", csp)
	}
}

// A round's client is followed where it says its daemon is: one it started (crit started again), the review's own; never
// crit's own restart of the session (it drops --output: a checkout's config would choose where the review is kept), another
// session, nor another daemon.
func TestFollow(t *testing.T) {
	for line, want := range map[string]struct {
		ok        bool
		port, pid int
	}{
		"Started crit daemon at http://localhost:5 (session s, PID 9)\n":   {true, 5, 9},
		"Connected to crit daemon at http://localhost:1 (session s)\n":     {true, 1, 2},
		"Connected to crit daemon at http://localhost:7 (session s)\n":     {false, 1, 2},
		"Restarted crit daemon at http://localhost:5 (session s, PID 9)\n": {false, 1, 2},
		"Started crit daemon at http://localhost:5 (session t, PID 9)\n":   {false, 1, 2},
		"Error: no review found for session s\n":                           {false, 1, 2},
	} {
		rv := &Review{ID: "x", session: "s", port: 1, daemonPid: 2}
		out := &critStderr{found: make(chan []string, 1)}
		out.Write([]byte(line))
		ended := make(chan struct{})
		close(ended)
		ok := rv.follow(out, ended)
		if port, pid := rv.daemon(); ok != want.ok || port != want.port || pid != want.pid {
			t.Errorf("%q: %v, port %d, pid %d; want %+v", line, ok, port, pid, want)
		}
	}
}

// crash kills crit's daemon as a crash would and waits until it is gone: the port it listened on.
func crash(t *testing.T, dir string) string {
	t.Helper()
	port, pid, _ := strings.Cut(fakeFile(dir, "daemon"), " ")
	n, _ := strconv.Atoi(pid)
	syscall.Kill(n, syscall.SIGKILL)
	waitUntil(t, "its daemon is gone", func() bool { return syscall.Kill(n, 0) != nil })
	return port
}

// restarted is whether rv's crit, started again, waits for Finish Review and the bridge knows where its daemon listens now:
// its log line, the last of follow, as the fake's files say it runs before the bridge has read where (a 503 till then).
func restarted(rv *Review, dir string) func() bool {
	again := regexp.MustCompile(`review ` + rv.ID + `: its crit started again: port \d+, daemon pid \d+`)
	return func() bool {
		logs.Lock()
		defer logs.Unlock()
		return critCycles(dir) == 2 && again.Match(logs.Bytes())
	}
}

// scriptHash is an inline script's CSP hash source.
func scriptHash(s string) string {
	x := sha256.Sum256([]byte(s))
	return "'sha256-" + base64.StdEncoding.EncodeToString(x[:]) + "'"
}

// A round's comments no one can take stay for the app, across a restart, until dismissed; the review goes on to its
// next round at once.
func TestNoOneTakesIt(t *testing.T) {
	c, srv, dir := fake(t, nil)
	deliverTo(c, func(context.Context) bool { return false })
	rv, path, ck := opened(t, c, srv, agentJob(repo(t)))
	waitUntil(t, "the round waits for Finish Review", func() bool { return critCycles(dir) == 1 })
	get(t, "POST", srv+path+"api/finish", ck)
	waitUntil(t, "it is kept for the app", func() bool { v := c.Views(); return len(v) == 2 && v[1].Undelivered != nil })
	v := c.Views()[1]
	if v.ID == rv.ID || v.PaneID == nil || *v.PaneID != "p9" || v.Desk != "h1" || !strings.Contains(*v.Undelivered, "- f.txt:2-3 [c_1]: why B?") {
		t.Errorf("kept: %+v %q", v, *v.Undelivered)
	}
	waitUntil(t, "the next round waits for Finish Review", func() bool { return critCycles(dir) == 2 })
	if stopped(dir)() {
		t.Error("its daemon was stopped")
	}
	state := filepath.Dir(c.file)
	if got := New(state).Views(); len(got) != 1 || got[0].ID != v.ID || *got[0].Undelivered != *v.Undelivered {
		t.Errorf("after a restart: %+v", got)
	}
	if !c.Dismiss(v.ID) {
		t.Fatal("Dismiss: none")
	}
	if got := c.Views(); len(got) != 1 || got[0].ID != rv.ID || len(New(state).Views()) != 0 {
		t.Errorf("after Dismiss: %+v (the review runs on)", got)
	}
}

// A start answers once crit's review is ready (its /api/session no longer 503: a PR's fetch), so the page opens on it.
func TestWaitsForItsReview(t *testing.T) {
	t.Setenv("FAKE_CRIT_SLOW", "1")
	c, srv, _ := fake(t, nil)
	began := time.Now()
	_, path, ck := opened(t, c, srv, agentJob(repo(t)))
	if took := time.Since(began); took < 600*time.Millisecond {
		t.Errorf("answered after %s, before its review was ready", took)
	}
	if code, out, _ := get(t, "GET", srv+path+"api/session", ck); code != 200 || out != `{"mode":"git"}` {
		t.Errorf("its review: %d %s", code, out)
	}
}

// A start that fails (crit ending, before or after its start line; its review never ready) is its error, hands nothing
// over and stops the daemon it started.
func TestStartFails(t *testing.T) {
	for _, k := range []struct {
		env      []string
		deadline time.Duration // 0: the usual
		err      string
		left     bool // a daemon it started and left running: stopped by its shutdown
	}{
		{[]string{"FAKE_CRIT_FAIL"}, 0, "crit ended: Error: not in a version-controlled repository and no files specified", false},
		{[]string{"FAKE_CRIT_FAIL_AFTER_START"}, 0, "crit ended: Error: could not fetch the pull request", true},
		// the deadline's SIGTERM, on which a crit may end with 0
		{[]string{"FAKE_CRIT_NEVER_READY", "FAKE_CRIT_TERM_EXIT0"}, 2 * time.Second, "crit didn't start within 2s", false},
	} {
		t.Run(k.env[0], func(t *testing.T) {
			for _, e := range k.env {
				t.Setenv(e, "1")
			}
			var ended atomic.Int32 // ended's last step (after any hand-over): a failed start has no other change
			c, _, dir := fake(t, func(c *Reviews) {
				c.StartTimeout, c.OnChange = cmp.Or(k.deadline, c.StartTimeout), func() { ended.Add(1) }
			})
			got := deliverTo(c, taken)
			if _, err := c.Open(context.Background(), agentJob(repo(t))); err == nil || err.Error() != k.err {
				t.Errorf("Open: %v", err)
			}
			waitUntil(t, "its crit has ended", func() bool { return ended.Load() > 0 })
			if k.left {
				waitUntil(t, "the daemon it started is stopped", stopped(dir))
			}
			if len(got) != 0 || len(c.Views()) != 0 {
				t.Errorf("handed over %d, kept %+v", len(got), c.Views())
			}
		})
	}
}

// A review no page looks at is stopped after its idle time; one with a request in flight (its page's event stream) isn't.
func TestIdle(t *testing.T) {
	idle := 200 * time.Millisecond
	c, srv, _ := fake(t, func(c *Reviews) { c.idle = idle })
	rv, path, ck := opened(t, c, srv, agentJob(repo(t)))
	req, _ := http.NewRequest("GET", srv+path+"api/events", nil)
	req.AddCookie(&http.Cookie{Name: critCookie, Value: ck})
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	if line, _ := bufio.NewReader(res.Body).ReadString('\n'); line != "data: hi\n" {
		t.Errorf("the event stream: %q", line)
	}
	time.Sleep(4 * idle)
	if code, _, _ := get(t, "GET", srv+path, ck); code != 200 {
		t.Fatalf("stopped while its page was open: %d", code)
	}
	res.Body.Close()
	// (not by asking for its page: a request is what keeps it)
	waitUntil(t, "the idle review is stopped", func() bool { c.mu.Lock(); defer c.mu.Unlock(); return len(c.byID) == 0 })
	<-rv.done // it is forgotten before its daemon is stopped, and the fake's writes into its dir at that
}

// A review off the list but still ending (here a move of its worktree on its way) is waited for as the bridge stops, so
// its worktree is gone by then; one that never ends holds the stop no longer than StopAll's wait, and once, as the
// bridge's end asks twice (Serve, then the server's close).
func TestStopAllWaitsForEnding(t *testing.T) {
	c, _, _ := fake(t, nil)
	r := repo(t)
	git(t, r, "commit", "-q", "--allow-empty", "-m", "base")
	git(t, r, "branch", "feat")
	wt := reviewWorktreeDir(r, "7")
	ending := func() *Review {
		t.Helper()
		rv, err := c.Open(context.Background(), Job{Dir: wt, Args: []string{"--no-open"}, WtRepo: r, PRNum: "7", Branch: "feat", Desk: "h1"})
		if err != nil {
			t.Fatal(err)
		}
		rv.moveMu.Lock()
		c.Dismiss(rv.ID)
		waitUntil(t, "it is off the list", func() bool { c.mu.Lock(); defer c.mu.Unlock(); return len(c.byID) == 0 })
		return rv
	}
	rv := ending()
	time.AfterFunc(200*time.Millisecond, rv.moveMu.Unlock)
	c.StopAll()()
	if _, err := os.Stat(wt); !os.IsNotExist(err) {
		t.Errorf("the bridge stopped with the review's worktree left: %v", err)
	}
	<-rv.done

	rv = ending()
	began := time.Now()
	c.StopAll()()
	c.StopAll()()
	if d := time.Since(began); d < 2*time.Second || d > 4*time.Second {
		t.Errorf("a review that never ends held the stop for %s", d)
	}
	rv.moveMu.Unlock()
	<-rv.done
}

// A PR with no checkout on its branch (two stacked PRs in one worktree, say) is reviewed in a worktree of the bridge's,
// next to its repo's checkout, detached at the branch's latest commit: the local one (a worker's commits, unpushed) unless
// origin's is ahead; against the PR's base. It moves there again as comments change (a worker's reply) and before each
// next round, its page's bar says when it is older, and it goes with the review. A dir in its place that isn't one is
// never touched; a fork's PR's is origin's refs/pull/<n>/head.
func TestReviewWorktree(t *testing.T) {
	c, srv, dir := fake(t, func(c *Reviews) { c.settle, c.look = 10*time.Millisecond, 0 })
	deliverTo(c, func(context.Context) bool { return false }) // its Desk stopped: no one takes it
	r := repo(t)
	tmp, _ := filepath.EvalSymlinks(t.TempDir())
	origin := filepath.Join(tmp, "o", "r.git") // its last two parts name o/r, as a github.com url's do
	os.MkdirAll(origin, 0o700)
	git(t, origin, "init", "-q", "--bare")
	git(t, r, "remote", "add", "origin", origin)
	git(t, r, "commit", "-q", "--allow-empty", "-m", "base")
	main := git(t, r, "symbolic-ref", "--short", "HEAD")
	base := git(t, r, "rev-parse", "HEAD")
	commit := func(parent, msg string) string {
		return git(t, r, "commit-tree", "-p", parent, "-m", msg, parent+"^{tree}")
	}
	c1 := commit(base, "feat")
	git(t, r, "update-ref", "refs/heads/feat", c1)
	git(t, r, "push", "-q", "origin", main, "feat")
	ghSays(t, "case \"$*\" in\n\"pr view https://github.com/o/r/pull/7 \"*) echo \"feat "+main+" false\";;\n"+
		"\"pr view https://github.com/o/r/pull/8 \"*) echo \"feat2 feat false\";;\n"+
		"\"pr view https://github.com/o/r/pull/9 \"*) echo \"theirs "+main+" true\";;\nesac")
	st := &model.State{Workspaces: []*model.WorkspaceNode{{Worktree: &model.WorktreeInfo{RepoKey: r, CheckoutPath: r}}}}
	job := func(n string) Job {
		t.Helper()
		j, err := c.PRJob(st, Job{URL: "https://github.com/o/r/pull/" + n, Desk: "h1", Account: account.ForConfigDir("", ""), Of: "PR " + n})
		if err != nil {
			t.Fatal(err)
		}
		return j
	}
	// gone: `git worktree remove` deletes the dir first, then its entry in .git/worktrees, so the dir alone can be gone
	// while `git worktree list` still has it
	gone := func(dir string) func() bool {
		return func() bool {
			_, err := os.Stat(dir)
			return os.IsNotExist(err) && !strings.Contains(git(t, r, "worktree", "list"), dir)
		}
	}
	wt := reviewWorktreeDir(r, "7")
	rv, page, ck := opened(t, c, srv, job("7"))
	if got, _ := c.PRJob(nil, Job{Desk: "h1", URL: "https://github.com/o/r/pull/7"}); got.Dir != wt || got.PRNum != "7" { // nothing looked up
		t.Errorf("asked again: %+v, not the running one's", got)
	}
	var seen map[string]any
	json.Unmarshal([]byte(fakeFile(dir, "seen.json")), &seen)
	if seen["cwd"] != wt || fmt.Sprint(seen["args"]) != "[--no-open --base-branch "+main+"]" {
		t.Fatalf("crit ran in %v as %v", seen["cwd"], seen["args"])
	}
	at := func() string {
		out, _ := exec.Command("git", "-C", wt, "rev-parse", "HEAD").Output()
		return strings.TrimSpace(string(out))
	}
	if got := at(); got != c1 || git(t, wt, "status", "--short", "--branch") != "## HEAD (no branch)" {
		t.Errorf("its worktree is at %s (%s), want %s detached", got, git(t, wt, "status", "--short", "--branch"), c1)
	}
	port, _, _ := strings.Cut(fakeFile(dir, "daemon"), " ")
	reply := func() int { // a worker's `crit comment`: its event to whom listens
		resp, err := http.Post("http://127.0.0.1:"+port+"/api/fake-reply", "", nil)
		if err != nil {
			return 0
		}
		defer resp.Body.Close()
		n, _ := io.ReadAll(resp.Body)
		i, _ := strconv.Atoi(string(n))
		return i
	}
	// the worker commits its fix on the branch, unpushed, and answers: the worktree moves there
	c2 := commit(c1, "fix")
	git(t, r, "update-ref", "refs/heads/feat", c2)
	waitUntil(t, "the bridge listens to its comments", func() bool { return reply() > 0 })
	waitUntil(t, "it moves to the commit", func() bool { return at() == c2 })
	// someone pushed past it: the next round is on origin's, before it starts
	c3 := commit(c2, "pushed by someone")
	git(t, r, "push", "-q", "origin", c3+":refs/heads/feat")
	waitUntil(t, "the round waits for Finish Review", func() bool { return critCycles(dir) == 1 })
	http.Post("http://127.0.0.1:"+port+"/api/finish", "", nil)
	waitUntil(t, "the next round waits for Finish Review", func() bool { return critCycles(dir) == 2 })
	if got := at(); got != c3 {
		t.Errorf("the next round's: at %s, want origin's %s", got, c3)
	}
	// no one took its comments: kept, telling to commit on the branch, not to push
	if v := c.Views(); len(v) != 2 || v[1].Undelivered == nil || !strings.Contains(*v[1].Undelivered, "Commit your fixes on the branch feat before you answer") {
		t.Errorf("the State's reviews: %+v", v)
	}
	// its page's bar: the commit it shows and its branch's latest; pushed past it mid-round, it says so, and its button
	// moves it there
	bar := func(method, p string) string {
		t.Helper()
		_, out, _ := get(t, method, srv+page+p, ck)
		return out
	}
	if got := bar("GET", ".yoicks/head"); got != `{"ok":true,"shown":"`+c3+`","latest":"`+c3+`"}` {
		t.Errorf("on its branch's latest: %s", got)
	}
	c4 := commit(c3, "pushed mid-round")
	git(t, r, "push", "-q", "origin", c4+":refs/heads/feat")
	if got := bar("GET", ".yoicks/head"); got != `{"ok":true,"shown":"`+c3+`","latest":"`+c4+`"}` {
		t.Errorf("pushed past it: %s", got)
	}
	bar("GET", ".yoicks/refresh") // not a GET: crit's, which moves nothing
	if got := at(); got != c3 {
		t.Errorf("moved by a GET: at %s", got)
	}
	// the button: the worktree moved; the page shows it once reloaded (crit redraws its code only at a round or a load)
	if got := bar("POST", ".yoicks/refresh"); got != `{"ok":true,"shown":"`+c3+`","latest":"`+c4+`"}` || at() != c4 {
		t.Errorf("its button: %s, at %s", got, at())
	}
	bar("GET", "") // its reload
	if got := bar("GET", ".yoicks/head"); got != `{"ok":true,"shown":"`+c4+`","latest":"`+c4+`"}` {
		t.Errorf("reloaded: %s", got)
	}
	if code, _, _ := get(t, "GET", srv+page+".yoicks/head", ""); code != 404 {
		t.Errorf("without its cookie: %d", code)
	}
	// its daemon gone mid-round (a crash): crit restarts it, and its comments are followed there
	old := crash(t, dir)
	waitUntil(t, "crit restarts its daemon", func() bool {
		if p, pid, _ := strings.Cut(fakeFile(dir, "daemon"), " "); pid != "" { // not the file as it is being written
			port = p
		}
		return port != old
	})
	c5 := commit(c4, "fix after the restart")
	git(t, r, "update-ref", "refs/heads/feat", c5)
	waitUntil(t, "the bridge listens to its comments again", func() bool { return reply() > 0 })
	waitUntil(t, "it moves to the commit", func() bool { return at() == c5 })
	c.Dismiss(rv.ID)
	waitUntil(t, "its worktree is gone and unlisted", gone(wt))

	// a dir in its place that isn't one of its worktrees: no review, the dir as it was
	git(t, r, "update-ref", "refs/heads/feat2", commit(c3, "upper"))
	in := reviewWorktreeDir(r, "8")
	os.Mkdir(in, 0o700)
	os.WriteFile(filepath.Join(in, "mine"), []byte("x"), 0o600)
	if _, err := c.Open(context.Background(), job("8")); err == nil || !strings.Contains(err.Error(), "in the way") {
		t.Errorf("a dir in the way: %v", err)
	}
	if fakeFile(in, "mine") != "x" {
		t.Error("the dir in the way was touched")
	}
	// nor the user's own clean, detached worktree there, nor a symlink to one: never checked out over, nor removed
	os.RemoveAll(in)
	mine := filepath.Join(tmp, "mine")
	git(t, r, "worktree", "add", "-q", "--detach", mine, base)
	os.WriteFile(filepath.Join(mine, ".env"), []byte("x"), 0o600) // untracked: what a removal would take
	os.WriteFile(filepath.Join(r, ".git", "info", "exclude"), []byte(".env\n"), 0o600)
	for _, place := range []func(){
		func() { os.Symlink(mine, in) },
		func() { os.Remove(in); git(t, r, "worktree", "move", mine, in); mine = in },
	} {
		place()
		if _, err := c.Open(context.Background(), job("8")); err == nil || !strings.Contains(err.Error(), "in the way") {
			t.Errorf("the user's worktree in the way: %v", err)
		}
		if got := git(t, mine, "rev-parse", "HEAD"); got != base {
			t.Errorf("the user's worktree was moved to %s", got)
		}
		if fakeFile(mine, ".env") != "x" {
			t.Error("the user's worktree was removed")
		}
	}
	// a fork's PR: origin's refs/pull/<n>/head, in a worktree a review of this bridge left (its lock's reason: taken, moved
	// there)
	git(t, r, "push", "-q", "origin", c1+":refs/pull/9/head")
	left := reviewWorktreeDir(r, "9")
	git(t, r, "worktree", "add", "-q", "--lock", "--reason", c.owner, "--detach", left, base)
	rv, _, _ = opened(t, c, srv, job("9"))
	if got := git(t, left, "rev-parse", "HEAD"); got != c1 {
		t.Errorf("a fork's PR at %s, want %s", got, c1)
	}
	c.Dismiss(rv.ID)
	waitUntil(t, "its worktree is gone and unlisted", gone(left))
	// one left so, its dir since deleted by hand: git still has it, locked, and would refuse a new one there. Its entry is
	// cleared, the user's own (locked for another reason) never: that review is refused, the entry as it was
	git(t, r, "worktree", "add", "-q", "--lock", "--reason", "mine", "--detach", left, base)
	os.RemoveAll(left)
	if _, err := c.Open(context.Background(), job("9")); err == nil || !strings.Contains(git(t, r, "worktree", "list"), left+" "+base[:7]+" (detached HEAD) locked") {
		t.Errorf("the user's missing worktree: %v, %s", err, git(t, r, "worktree", "list"))
	}
	git(t, r, "worktree", "remove", "-f", "-f", left)
	git(t, r, "worktree", "add", "-q", "--lock", "--reason", c.owner, "--detach", left, base)
	os.RemoveAll(left)
	rv, _, _ = opened(t, c, srv, job("9"))
	if got := git(t, left, "rev-parse", "HEAD"); got != c1 {
		t.Errorf("a fork's PR at %s, want %s", got, c1)
	}
	c.Dismiss(rv.ID)
	waitUntil(t, "its worktree is gone and unlisted", gone(left))
}

// A review of no Desk configured (an agent no Desk's account has, a Desk since taken out) shows on the first one.
func TestViewsDesk(t *testing.T) {
	c := New("")
	c.undelivered = []keptRound{{ID: "a", Desk: ""}, {ID: "b", Desk: "gone"}, {ID: "c", Desk: "h2"}}
	var desks []string
	for _, v := range c.Views("h1", "h2") {
		desks = append(desks, v.Desk)
	}
	if !slices.Equal(desks, []string{"h1", "h1", "h2"}) {
		t.Errorf("desks %v", desks)
	}
}

// crit gone mid-request (no answer from its port): the proxy's own 502 runs no script either, as Serve took its CSP off
func TestProxyErrorSandboxed(t *testing.T) {
	p := (&Review{ID: "x", port: 1}).newProxy()
	p.Transport = gone{}
	rec := httptest.NewRecorder()
	p.ServeHTTP(rec, httptest.NewRequest("GET", "/crit/x/", nil))
	res := rec.Result() // the head as it went out
	if csp := res.Header.Values("Content-Security-Policy"); res.StatusCode != http.StatusBadGateway || len(csp) != 1 || csp[0] != "sandbox" {
		t.Errorf("crit gone: %d, CSP %q", res.StatusCode, csp)
	}
}

// gone is a transport to a crit that no longer answers.
type gone struct{}

func (gone) RoundTrip(*http.Request) (*http.Response, error) {
	return nil, errors.New("connection refused")
}

func TestStartLine(t *testing.T) {
	for line, want := range map[string][]string{
		"Started crit daemon at http://localhost:39829 (session b74b5dfc421b, PID 3804970)\n": {"Started", "39829", "b74b5dfc421b", "3804970"},
		"Connected to crit daemon at http://localhost:4100 (session b74b5dfc421b)\n":          {"Connected to", "4100", "b74b5dfc421b", ""},
		"Error: not in a version-controlled repository\n":                                     nil,
		// a line of its own, after another
		"warning: x\nStarted crit daemon at http://localhost:4100 (session s1, PID 7)\n": {"Started", "4100", "s1", "7"},
		// never one inside another line (a path or a branch crit quotes) nor one with more after it
		"warning: x Started crit daemon at http://localhost:4100 (session s1, PID 7)\n":          nil,
		"Started crit daemon at http://localhost:4100 (session s1, PID 7) and more\n":            nil,
		"warning: x Connected to crit daemon at http://localhost:4100 (session s1)\nnext line\n": nil,
	} {
		e := &critStderr{found: make(chan []string, 1)}
		// in two writes, cut mid-line
		e.Write([]byte(line[:10]))
		e.Write([]byte(line[10:]))
		var got []string
		select {
		case got = <-e.found:
		default:
		}
		if !slices.Equal(got, want) {
			t.Errorf("%q: %q, want %q", line, got, want)
		}
	}
}

// the cookie is Secure where the tab came over https (tailscale serve's X-Forwarded-Proto, or TLS of the bridge's own),
// and not over plain http (a bridge used on the PC as is), where a browser wouldn't send it back
func TestCookieSecure(t *testing.T) {
	c, srv, _ := fake(t, nil)
	rv, err := c.Open(context.Background(), agentJob(repo(t)))
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	for proto, want := range map[string]bool{"": false, "http": false, "https": true} {
		req, _ := http.NewRequest("GET", srv+"/crit/"+rv.ID+"/?code="+rv.Code(), nil)
		if proto != "" {
			req.Header.Set("X-Forwarded-Proto", proto)
		}
		resp, err := noRedirect.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		resp.Body.Close()
		if cks := resp.Cookies(); len(cks) != 1 || cks[0].Secure != want {
			t.Errorf("X-Forwarded-Proto %q: %v, want Secure %v", proto, resp.Header.Values("Set-Cookie"), want)
		}
	}
	tlsSrv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { c.Serve(w, r, r.URL.EscapedPath()) }))
	defer tlsSrv.Close()
	cl := tlsSrv.Client()
	cl.CheckRedirect = noRedirect.CheckRedirect
	resp, err := cl.Get(tlsSrv.URL + "/crit/" + rv.ID + "/?code=" + rv.Code())
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if cks := resp.Cookies(); len(cks) != 1 || !cks[0].Secure {
		t.Errorf("over TLS: %v, want Secure", resp.Header.Values("Set-Cookie"))
	}
}

// Where crit keeps a review is crit's own choice (the user's own config's output, else crit's own folder, whatever its
// version and layout): no --output, unless the checkout's .crit.config.json sets an output, which crit takes over the
// user's unasked (a PR's would choose where its review is kept): then the bridge's own folder. Any key crit could read as
// its output counts, whatever its value (a bad port has crit re-encode the file, sorted, so another spelling's value may
// win), and failing closed, so does a config it can't read as having none, never read past a regular file's 1 MiB (a
// symlink to /dev/zero). Each client's start looks.
func TestCritOutput(t *testing.T) {
	own := "/the/bridge's"
	for _, k := range []struct {
		name, cfg string // cfg "": none
		set       bool
	}{
		{"none", "", false},
		{"no output", `{"port": 7, "ignore_patterns": ["*.lock"]}`, false},
		{"null", `null`, false},
		{"output", `{"output": "/the/repo's"}`, true},
		{"an empty output", `{"output": ""}`, true},
		{"a bad port", `{"port": "x", "output": "/the/repo's"}`, true},
		{"another spelling wins", `{"output": "/the/repo's", "Output": "", "port": "x"}`, true},
		{"OUTPUT", `{"OUTPUT": "/the/repo's"}`, true},
		{"escaped", `{"\u006futput": "/the/repo's"}`, true},
		{"not JSON", `{"output": "/the/repo's",}`, true},
		{"not an object", `[{"output": "/the/repo's"}]`, true},
		{"over 1 MiB", `{"port": 7, "x": "` + strings.Repeat("a", 1<<20) + `"}`, true},
		{"a device", "->/dev/zero", true},
		{"a dir", "dir", true},
		{"dangling", "->/nowhere/at/all", false},
	} {
		t.Run(k.name, func(t *testing.T) {
			dir := t.TempDir()
			p := filepath.Join(dir, ".crit.config.json")
			switch {
			case strings.HasPrefix(k.cfg, "->"):
				os.Symlink(k.cfg[2:], p)
			case k.cfg == "dir":
				os.Mkdir(p, 0o700)
			case k.cfg != "":
				os.WriteFile(p, []byte(k.cfg), 0o600)
			}
			var want []string
			if k.set {
				want = []string{"--output", own}
			}
			if got := critOutput(dir, own); !slices.Equal(got, want) {
				t.Errorf("%v, want %v", got, want)
			}
		})
	}

	dir, state := t.TempDir(), t.TempDir()
	c := New(state)
	c.Bin = "crit"
	os.WriteFile(filepath.Join(dir, ".crit.config.json"), []byte(`{"output": "/the/repo's"}`), 0o600)
	if cmd, _ := c.client(&Review{Job: Job{Dir: dir}}, "--no-open"); !slices.Equal(cmd.Args[1:], []string{"--no-open", "--output", filepath.Join(state, "crit")}) {
		t.Errorf("a round's client: %v", cmd.Args[1:])
	}
	os.Remove(filepath.Join(dir, ".crit.config.json"))
	if cmd, _ := c.client(&Review{Job: Job{Dir: dir}}, "--no-open"); !slices.Equal(cmd.Args[1:], []string{"--no-open"}) {
		t.Errorf("no config: %v", cmd.Args[1:])
	}
}
