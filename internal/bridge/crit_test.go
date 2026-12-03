package bridge

import (
	"bufio"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"regexp"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"testing"
	"time"

	"github.com/y011d4/herdr-yoicks/tools/fakeherdr"
)

// The test binary is also the fake crit the bridge runs (YOICKS_TEST_FAKE_CRIT): as the real one, a `crit` that
// starts a daemon in a session of its own, says where it listens on stderr, and waits for the review to finish;
// SIGTERM'd, it stops the daemon it started. What it saw (its args, dir, crit's env) goes into FAKE_CRIT_DIR.
func init() {
	switch os.Getenv("YOICKS_TEST_FAKE_CRIT") {
	case "fg":
		fakeCritForeground()
	case "daemon":
		fakeCritDaemon()
	}
}

// a finished round's open comments, as `crit comments --json` gives them
const fakeCritComments = `[{"scope":"review","id":"r_1","start_line":0,"end_line":0,"body":"overall: fine"},` +
	`{"scope":"line","path":"f.txt","id":"c_1","start_line":2,"end_line":3,"body":"why B?\nsecond line",` +
	`"replies":[{"id":"rp_1","author":"agent","body":"it marks\nthe header"},{"id":"rp_2","author":"","body":"still?"}]},` +
	`{"scope":"file","path":"g.go","id":"c_2","start_line":0,"end_line":0,"body":"split this file"}]`

// A round's client: the first starts the daemon, `--session fake` connects to it (crit's next round); each waits for
// Finish Review and ends with 0, `approved: true` (its daemon then stopped, as crit does) once FAKE_CRIT_DIR/approve is
// there, else `approved: false`. Each run's args go on a line of FAKE_CRIT_DIR/runs.
func fakeCritForeground() {
	dir := os.Getenv("FAKE_CRIT_DIR")
	cwd, _ := os.Getwd()
	if len(os.Args) > 1 && os.Args[1] == "comments" { // crit comments --json --session <id>: only while its daemon runs
		b, _ := json.Marshal(map[string]any{"args": os.Args[1:], "cwd": cwd})
		os.WriteFile(filepath.Join(dir, "comments-seen.json"), b, 0o600)
		if _, err := os.Stat(filepath.Join(dir, "shutdown")); err == nil {
			fmt.Fprintln(os.Stderr, "no active review session fake")
			os.Exit(1)
		}
		fmt.Print(fakeCritComments)
		os.Exit(0)
	}
	if f, err := os.OpenFile(filepath.Join(dir, "runs"), os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o600); err == nil {
		fmt.Fprintln(f, strings.Join(os.Args[1:], " "))
		f.Close()
	}
	var port, pid string
	if len(os.Args) > 2 && os.Args[1] == "--session" {
		b, _ := os.ReadFile(filepath.Join(dir, "daemon"))
		port, pid, _ = strings.Cut(string(b), " ")
		fmt.Fprintf(os.Stderr, "Connected to crit daemon at http://localhost:%s (session fake)\n", port)
	} else {
		seen := map[string]any{"args": os.Args[1:], "cwd": cwd}
		for _, k := range []string{"CRIT_SHARE_URL", "CRIT_HOST", "CRIT_PUBLIC_URL", "CRIT_NO_UPDATE_CHECK", "CLAUDE_CONFIG_DIR"} {
			if v, ok := os.LookupEnv(k); ok {
				seen[k] = v
			}
		}
		b, _ := json.Marshal(seen)
		os.WriteFile(filepath.Join(dir, "seen.json"), b, 0o600)
		if os.Getenv("FAKE_CRIT_FAIL") != "" {
			fmt.Fprintln(os.Stderr, "Error: not in a version-controlled repository and no files specified")
			os.Exit(1)
		}
		d := exec.Command(os.Args[0])
		d.Env = append(os.Environ(), "YOICKS_TEST_FAKE_CRIT=daemon")
		d.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
		out, _ := d.StdoutPipe()
		if err := d.Start(); err != nil {
			os.Exit(2)
		}
		port, _ = bufio.NewReader(out).ReadString('\n')
		port, pid = strings.TrimSpace(port), strconv.Itoa(d.Process.Pid)
		os.WriteFile(filepath.Join(dir, "daemon"), []byte(port+" "+pid), 0o600)
		sig := make(chan os.Signal, 1)
		signal.Notify(sig, syscall.SIGTERM)
		go func() {
			<-sig
			d.Process.Signal(syscall.SIGTERM)
			if os.Getenv("FAKE_CRIT_TERM_EXIT0") != "" { // as a crit may end on a SIGTERM
				os.Exit(0)
			}
			os.Exit(143)
		}()
		fmt.Fprintf(os.Stderr, "Started crit daemon at http://localhost:%s (session fake, PID %d)\n", port, d.Process.Pid)
		if os.Getenv("FAKE_CRIT_FAIL_AFTER_START") != "" { // a PR it can't fetch: its daemon left to whom started it
			fmt.Fprintln(os.Stderr, "Error: could not fetch the pull request")
			os.Exit(1)
		}
	}
	res, err := http.Get("http://127.0.0.1:" + port + "/api/review-cycle") // until Finish Review (or its daemon's end)
	if err == nil {
		io.Copy(os.Stdout, res.Body)
	}
	if _, err := os.Stat(filepath.Join(dir, "approve")); err == nil {
		fmt.Fprintln(os.Stderr, "approved: true")
		if res, err := http.Post("http://127.0.0.1:"+port+"/api/shutdown?pid="+pid, "", nil); err == nil {
			res.Body.Close()
		}
		os.Exit(0)
	}
	fmt.Fprintln(os.Stderr, "approved: false")
	os.Exit(0)
}

func fakeCritDaemon() {
	dir := os.Getenv("FAKE_CRIT_DIR")
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		os.Exit(2)
	}
	fmt.Println(ln.Addr().(*net.TCPAddr).Port)
	os.Stdout.Close()
	finished := make(chan struct{})
	mux := http.NewServeMux()
	// its review not ready yet for a while (a PR being fetched): 503, as crit answers then
	readyAt := time.Now()
	if os.Getenv("FAKE_CRIT_SLOW") != "" {
		readyAt = readyAt.Add(700 * time.Millisecond)
	}
	if os.Getenv("FAKE_CRIT_NEVER_READY") != "" { // a PR whose fetch never ends
		readyAt = readyAt.Add(time.Hour)
	}
	mux.HandleFunc("/api/session", func(w http.ResponseWriter, r *http.Request) {
		if time.Now().Before(readyAt) {
			http.Error(w, `{"status":"loading"}`, http.StatusServiceUnavailable)
			return
		}
		fmt.Fprint(w, `{"mode":"git"}`)
	})
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		fmt.Fprint(w, "<!DOCTYPE html><html><head><title>fake</title><script>var boot = 1;</script></head><body>review<script src=\"app.js\"></script></body></html>")
	})
	mux.HandleFunc("/app.js", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/javascript; charset=utf-8")
		fmt.Fprint(w, "var app = 1;")
	})
	mux.HandleFunc("/files/", func(w http.ResponseWriter, r *http.Request) { // a repository's files, by their type
		if strings.HasSuffix(r.URL.Path, ".js") {
			w.Header().Set("Content-Type", "text/javascript; charset=utf-8")
		} else if strings.HasSuffix(r.URL.Path, ".es") { // a type of /etc/mime.types a browser runs too
			w.Header().Set("Content-Type", "application/ecmascript")
		} else {
			w.Header().Set("Content-Type", "text/html; charset=utf-8")
		}
		fmt.Fprint(w, "from the repo")
	})
	mux.HandleFunc("/api/echo", func(w http.ResponseWriter, r *http.Request) {
		json.NewEncoder(w).Encode(map[string]string{"host": r.Host, "path": r.URL.Path, "query": r.URL.RawQuery, "method": r.Method,
			"cookie": r.Header.Get("Cookie"), "auth": r.Header.Get("Authorization")})
	})
	// its event stream: a comments-changed to each listener at each POST /api/fake-reply (a reply from `crit comment`),
	// which answers how many it reached
	var subsMu sync.Mutex
	subs := map[chan struct{}]bool{}
	mux.HandleFunc("/api/events", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		fmt.Fprint(w, "data: hi\n\n")
		w.(http.Flusher).Flush()
		ch := make(chan struct{}, 8)
		subsMu.Lock()
		subs[ch] = true
		subsMu.Unlock()
		defer func() { subsMu.Lock(); delete(subs, ch); subsMu.Unlock() }()
		for {
			select {
			case <-r.Context().Done():
				return
			case <-ch:
				fmt.Fprint(w, "event: comments-changed\ndata: {\"type\":\"comments-changed\"}\n\n")
				w.(http.Flusher).Flush()
			}
		}
	})
	mux.HandleFunc("/api/fake-reply", func(w http.ResponseWriter, r *http.Request) {
		subsMu.Lock()
		defer subsMu.Unlock()
		for ch := range subs {
			ch <- struct{}{}
		}
		fmt.Fprint(w, len(subs))
	})
	// each round's client waits for the next Finish Review
	var mu sync.Mutex
	mux.HandleFunc("/api/review-cycle", func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		f := finished
		if c, err := os.OpenFile(filepath.Join(dir, "cycles"), os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o600); err == nil {
			c.WriteString("x") // a byte each
			c.Close()
		}
		mu.Unlock()
		<-f
		fmt.Fprint(w, "The review finished.")
	})
	mux.HandleFunc("/api/finish", func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		close(finished)
		finished = make(chan struct{})
		mu.Unlock()
	})
	mux.HandleFunc("/api/shutdown", func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Query().Get("pid") != strconv.Itoa(os.Getpid()) || r.Header.Get("Origin") != "" {
			http.Error(w, "no", http.StatusConflict)
			return
		}
		os.WriteFile(filepath.Join(dir, "shutdown"), nil, 0o600)
		go func() { time.Sleep(50 * time.Millisecond); os.Exit(0) }()
	})
	sig := make(chan os.Signal, 1)
	signal.Notify(sig, syscall.SIGTERM)
	go func() { <-sig; os.Exit(0) }()
	http.Serve(ln, mux)
}

// critBridge is a bridge whose crit is the fake (tune: its reviews' times), with an agent pane p9 (account: the default one) in a git checkout's
// subdir; its FAKE_CRIT_DIR, and the checkout.
func critBridge(t *testing.T, tune func(*critReviews)) (b *testBridge, dir, repo string) {
	if runtime.GOOS != "linux" {
		t.Skip("a pane's Claude account is read from /proc: Linux only")
	}
	dir, repo = t.TempDir(), t.TempDir()
	t.Setenv("YOICKS_TEST_FAKE_CRIT", "fg")
	t.Setenv("FAKE_CRIT_DIR", dir)
	if out, err := exec.Command("git", "-C", repo, "init", "-q").CombinedOutput(); err != nil {
		t.Fatalf("git init: %v %s", err, out)
	}
	repo, _ = filepath.EvalSymlinks(repo)
	os.Mkdir(filepath.Join(repo, "sub"), 0o700)
	b = startBridge(t, Config{Orchestrators: []OrchestratorDef{deskDef(OrchestratorDef{Name: "h1"}, t.TempDir())}}, nil, func(s *server) {
		s.crits.bin = os.Args[0]
		if tune != nil {
			tune(s.crits)
		}
	})
	b.world.Add(fakeherdr.Pane{ID: "p9", Tab: "t9", Workspace: "w1", Agent: "claude", Status: "idle", Cwd: filepath.Join(repo, "sub"), Pid: defaultAgent(t)})
	b.fake.Emit("pane.created", map[string]any{"pane_id": "p9"})
	waitUntil(t, 5*time.Second, "p9 is in the state", func() bool { st := b.srv.client.State(); return st != nil && st.Pane("p9") != nil })
	return b, dir, repo
}

// critGet is a request to the review's page with its cookie (ck "": none).
func critGet(t *testing.T, b *testBridge, method, path, ck string) (int, string) {
	t.Helper()
	code, body, _ := critDo(t, b, method, path, ck)
	return code, body
}

func critDo(t *testing.T, b *testBridge, method, path, ck string) (int, string, http.Header) {
	t.Helper()
	req, _ := http.NewRequest(method, b.http.URL+path, nil)
	if ck != "" {
		req.AddCookie(&http.Cookie{Name: critCookie, Value: ck})
	}
	req.Header.Set("Authorization", "Bearer "+b.token)
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	out, _ := io.ReadAll(res.Body)
	return res.StatusCode, string(out), res.Header
}

// noRedirect is a client that shows a redirect rather than follow it.
var noRedirect = &http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}

// openCrit asks for p9's review and opens it as a tab does (its one-time code for the cookie): its path and cookie.
func openCrit(t *testing.T, b *testBridge) (path, ck string) {
	t.Helper()
	code, out, h := b.do(t, "POST", "/api/crit", b.token, []byte(`{"paneId":"p9"}`))
	if code != 200 || len((&http.Response{Header: h}).Cookies()) != 0 {
		t.Fatalf("POST /api/crit: %d %s (a cookie: %v)", code, out, h.Values("Set-Cookie"))
	}
	var res struct{ ID, Open string }
	json.Unmarshal([]byte(out), &res)
	path = "/crit/" + res.ID + "/"
	if !strings.HasPrefix(res.Open, path+"?code=") {
		t.Fatalf("open: %q", res.Open)
	}
	resp, err := noRedirect.Get(b.http.URL + res.Open)
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	c := resp.Cookies()
	if resp.StatusCode != http.StatusSeeOther || resp.Header.Get("Location") != path || resp.Header.Get("Referrer-Policy") != "no-referrer" ||
		len(c) != 1 || c[0].Name != critCookie || c[0].Path != path || !c[0].HttpOnly || c[0].SameSite != http.SameSiteLaxMode {
		t.Fatalf("the code's trade: %d to %q, cookie %v", resp.StatusCode, resp.Header.Get("Location"), resp.Header.Values("Set-Cookie"))
	}
	// used up
	if again, _ := noRedirect.Get(b.http.URL + res.Open); again.StatusCode != 404 || len(again.Cookies()) != 0 {
		t.Errorf("a code used again: %d %v", again.StatusCode, again.Header.Values("Set-Cookie"))
	}
	return path, c[0].Value
}

// critViews is the State's reviews.
func critViews(b *testBridge) []CritReviewView { return b.srv.crits.views() }

func TestCritReview(t *testing.T) {
	b, dir, repo := critBridge(t, nil)
	// on a branch of its own: its Approve says push it
	if out, err := exec.Command("git", "-C", repo, "symbolic-ref", "HEAD", "refs/heads/feat").CombinedOutput(); err != nil {
		t.Fatalf("git: %v %s", err, out)
	}
	logs := captureLog(t)
	if code, _, _ := b.do(t, "POST", "/api/crit", "", []byte(`{"paneId":"p9"}`)); code != 401 {
		t.Errorf("without the token: %d", code)
	}
	path, ck := openCrit(t, b)
	// its start, with its time, crit's session and where its daemon listens
	daemon, _ := os.ReadFile(filepath.Join(dir, "daemon"))
	port, pid, _ := strings.Cut(string(daemon), " ")
	started := regexp.MustCompile(`\[crit\] (\S+) review ` + strings.TrimSuffix(strings.TrimPrefix(path, "/crit/"), "/") + ` started in (.+)\n`).FindStringSubmatch(logs.String())
	if started == nil || started[2] != repo+": session fake, port "+port+", daemon pid "+pid {
		t.Errorf("logged %q", logs.String())
	} else if _, err := time.Parse(time.RFC3339, started[1]); err != nil {
		t.Errorf("its time: %v", err)
	}

	var seen map[string]any
	b0, _ := os.ReadFile(filepath.Join(dir, "seen.json"))
	json.Unmarshal(b0, &seen)
	if seen["cwd"] != repo || fmt.Sprint(seen["args"]) != "[--no-open]" || seen["CRIT_SHARE_URL"] != "" || seen["CRIT_PUBLIC_URL"] != "" ||
		seen["CRIT_HOST"] != "127.0.0.1" || seen["CRIT_NO_UPDATE_CHECK"] != "1" || seen["CLAUDE_CONFIG_DIR"] != nil {
		t.Errorf("crit ran as %v", seen)
	}

	for _, c := range []string{"", "0123456789abcdef0123456789abcdef"} {
		if code, _ := critGet(t, b, "GET", path, c); code != 404 {
			t.Errorf("the page with cookie %q: %d", c, code)
		}
	}
	if code, page := critGet(t, b, "GET", path, ck); code != 200 || !strings.Contains(page, "<head>"+critShim+critHeadBar+"<title>") {
		t.Errorf("the page: %d %s", code, page)
	}
	// its policy: only crit's own scripts run (its files; its inline ones and the shim, by hash)
	_, _, h := critDo(t, b, "GET", path, ck)
	sum := func(s string) string {
		x := sha256.Sum256([]byte(s))
		return "'sha256-" + base64.StdEncoding.EncodeToString(x[:]) + "'"
	}
	csp := h.Get("Content-Security-Policy")
	for _, want := range []string{"script-src 'self' 'wasm-unsafe-eval' " + sum(strings.TrimSuffix(strings.TrimPrefix(critShim, "<script>"), "</script>")) +
		" " + sum(strings.TrimSuffix(strings.TrimPrefix(critHeadBar, "<script>"), "</script>")) +
		" " + sum("var boot = 1;") + ";", "object-src 'none'", "base-uri 'none'", "frame-ancestors 'self'"} {
		if !strings.Contains(csp, want) {
			t.Errorf("the page's policy %q lacks %q", csp, want)
		}
	}
	// crit's own script stays one; a repository's file is never a script here, and opened as a page runs none
	for p, want := range map[string][2]string{
		"app.js":          {"text/javascript; charset=utf-8", ""},
		"files/x.js":      {"text/plain; charset=utf-8", "sandbox"},
		"files/page.html": {"text/html; charset=utf-8", "sandbox"},
		"files/x.es":      {"text/plain; charset=utf-8", "sandbox"},
	} {
		_, _, h := critDo(t, b, "GET", path+p, ck)
		if got := [2]string{h.Get("Content-Type"), h.Get("Content-Security-Policy")}; got != want || h.Get("X-Content-Type-Options") != "nosniff" {
			t.Errorf("%s: %q (nosniff %q), want %q", p, got, h.Get("X-Content-Type-Options"), want)
		}
	}
	// an agent's own checkout: no commit for the page's bar (it shows the working tree)
	if code, out := critGet(t, b, "GET", path+".yoicks/head", ck); code != 200 || out != `{"ok":true,"shown":"","latest":""}` {
		t.Errorf("its head: %d %s", code, out)
	}
	code, out := critGet(t, b, "GET", path+"api/echo?x=1", ck)
	var echo map[string]string
	json.Unmarshal([]byte(out), &echo)
	if code != 200 || !strings.HasPrefix(echo["host"], "127.0.0.1:") || echo["path"] != "/api/echo" || echo["query"] != "x=1" || echo["cookie"] != "" || echo["auth"] != "" {
		t.Errorf("crit got %d %v", code, echo)
	}
	for _, p := range []string{"api/share", "api/share-url", "api/auth/orgs", "api/shutdown", "api/%73hare", "api/x/../share", "api//auth/x"} {
		if code, _ := critGet(t, b, "POST", path+p, ck); code != 403 {
			t.Errorf("%s: %d", p, code)
		}
	}
	if again, _ := openCrit(t, b); again != path {
		t.Errorf("asked again: %s, not the running %s", again, path)
	}
	if v := critViews(b); len(v) != 1 || v[0].PaneID == nil || *v[0].PaneID != "p9" || v[0].URL != nil || v[0].Desk != "h1" || v[0].Undelivered != nil {
		t.Errorf("the State's reviews: %+v", v)
	}
	if code, _, _ := b.do(t, "GET", path+"?code=nope", "", nil); code != 404 {
		t.Errorf("a code that isn't one: %d", code)
	}

	// Finish Review with comments open: they go to the agent (read while its daemon has them), and once its turn on them
	// has ended the next round's client runs (crit's next_command) in the same page: its daemon is never stopped
	b.world.OnPrompt(func(pane, _ string) { b.world.Set(pane, "working"); b.world.Set(pane, "done") })
	critGet(t, b, "POST", path+"api/finish", ck)
	want := "My review of the changes in " + repo + " in crit (yoicks sent it at Finish Review): 3 comments.\n" +
		"- overall [r_1]: overall: fine\n- f.txt:2-3 [c_1]: why B?\n  second line\n  ↳ agent: it marks\n    the header\n  ↳ reply: still?\n" +
		"- g.go [c_2]: split this file\nMake your changes in " + repo + " and commit them before you answer, with the commit's hash in your " +
		"answer: the next round shows the checkout as it is then. Don't push: my Approve is the go-ahead. " +
		"Answer each in crit, not here: `crit comment --session fake "
	waitUntil(t, 5*time.Second, "the agent is told", func() bool { return len(b.world.Prompts()) == 1 })
	if p := b.world.Prompts()[0]; p.Pane != "p9" || !strings.HasPrefix(p.Text, want) {
		t.Errorf("told %s:\n%s\nwant it to begin:\n%s", p.Pane, p.Text, want)
	}
	var cs map[string]any
	b1, _ := os.ReadFile(filepath.Join(dir, "comments-seen.json"))
	json.Unmarshal(b1, &cs)
	if fmt.Sprint(cs["args"]) != "[comments --json --session fake]" || cs["cwd"] != repo {
		t.Errorf("comments read as %v", cs)
	}
	waitUntil(t, 5*time.Second, "the next round waits for Finish Review", func() bool { return critCycles(dir) == 2 })
	if got := critRuns(dir); !slices.Equal(got, []string{"--no-open", "--session fake --no-open"}) {
		t.Errorf("crit ran as %q", got)
	}
	if _, err := os.Stat(filepath.Join(dir, "shutdown")); err == nil {
		t.Error("its daemon was stopped")
	}
	if code, _ := critGet(t, b, "GET", path, ck); code != 200 {
		t.Errorf("the page in its next round: %d", code)
	}
	if v := critViews(b); len(v) != 1 || v[0].Undelivered != nil {
		t.Errorf("the State's reviews in its next round: %+v", v)
	}

	// Approve: crit's client stops its daemon, the agent is told, and the review and its page are gone
	os.WriteFile(filepath.Join(dir, "approve"), nil, 0o600)
	critGet(t, b, "POST", path+"api/finish", ck)
	waitUntil(t, 5*time.Second, "the review is gone", func() bool { code, _ := critGet(t, b, "GET", path, ck); return code == 404 })
	waitUntil(t, 5*time.Second, "the agent is told", func() bool { return len(b.world.Prompts()) == 2 })
	if p := b.world.Prompts()[1]; p.Text != "My review of the changes in "+repo+" in crit (yoicks sent it at Finish Review): approved. "+
		"That is your go-ahead, don't ask: commit anything left in "+repo+", push it with `git push origin feat`, and tell me the hash you pushed. "+
		"Nothing more: no merge, no force push, no other branch or remote." {
		t.Errorf("told %q", p.Text)
	}
	if v := critViews(b); len(v) != 0 {
		t.Errorf("the State's reviews after: %+v", v)
	}
	if len(critRuns(dir)) != 2 {
		t.Errorf("crit ran again after the Approve: %q", critRuns(dir))
	}
	if again, _ := openCrit(t, b); again == path {
		t.Error("a review that ended was given again")
	}
}

// critRuns is each run of the fake crit's client: its args.
func critRuns(dir string) []string {
	b, _ := os.ReadFile(filepath.Join(dir, "runs"))
	if s := strings.TrimSpace(string(b)); s != "" {
		return strings.Split(s, "\n")
	}
	return nil
}

// critCycles is how many clients have waited for a Finish Review.
func critCycles(dir string) int {
	b, _ := os.ReadFile(filepath.Join(dir, "cycles"))
	return len(b)
}

// A Stop while the agent works on a round's comments ends the review there: no next round, its daemon stopped.
func TestCritStopBetweenRounds(t *testing.T) {
	b, dir, _ := critBridge(t, nil)
	path, ck := openCrit(t, b)
	b.world.OnPrompt(func(pane, _ string) { b.world.Set(pane, "working") }) // a turn that doesn't end
	critGet(t, b, "POST", path+"api/finish", ck)
	waitUntil(t, 5*time.Second, "the agent is told", func() bool { return len(b.world.Prompts()) == 1 })
	if code, out, _ := b.do(t, "DELETE", "/api/crit/"+strings.Trim(strings.TrimPrefix(path, "/crit/"), "/"), b.token, nil); code != 200 {
		t.Fatalf("Stop: %d %s", code, out)
	}
	waitUntil(t, 5*time.Second, "it is gone", func() bool { return len(critViews(b)) == 0 })
	waitUntil(t, 5*time.Second, "the daemon is stopped", func() bool { _, err := os.Stat(filepath.Join(dir, "shutdown")); return err == nil })
	if got := critRuns(dir); len(got) != 1 {
		t.Errorf("crit ran as %q", got)
	}
}

// Stop (and an idle stop, the bridge's) hands nothing over: the user didn't finish it.
func TestCritStopHandsNothingOver(t *testing.T) {
	b, dir, _ := critBridge(t, nil)
	path, _ := openCrit(t, b)
	id := strings.Trim(strings.TrimPrefix(path, "/crit/"), "/")
	if code, _, _ := b.do(t, "DELETE", "/api/crit/"+id, "", nil); code != 401 {
		t.Errorf("without the token: %d", code)
	}
	if code, out, _ := b.do(t, "DELETE", "/api/crit/"+id, b.token, nil); code != 200 {
		t.Fatalf("Stop: %d %s", code, out)
	}
	waitUntil(t, 5*time.Second, "it is gone", func() bool { return len(critViews(b)) == 0 })
	time.Sleep(200 * time.Millisecond)
	if len(b.world.Prompts()) != 0 {
		t.Errorf("told after a Stop: %v", b.world.Prompts())
	}
	if _, err := os.Stat(filepath.Join(dir, "comments-seen.json")); err == nil {
		t.Error("its comments were read")
	}
	if code, _, _ := b.do(t, "DELETE", "/api/crit/"+id, b.token, nil); code != 404 {
		t.Errorf("Stop again: %d", code)
	}
}

// A round's comments no one can take (its agent gone by Finish Review) stay for the app, across a restart, until
// dismissed; the review goes on to its next round at once.
func TestCritNoOneTakesIt(t *testing.T) {
	b, dir, _ := critBridge(t, nil)
	path, ck := openCrit(t, b)
	running := critViews(b)[0].ID
	b.world.Remove("p9")
	b.fake.Emit("pane.closed", map[string]any{"pane_id": "p9"})
	critGet(t, b, "POST", path+"api/finish", ck)
	waitUntil(t, 5*time.Second, "it is kept for the app", func() bool { v := critViews(b); return len(v) == 2 && v[1].Undelivered != nil })
	v := critViews(b)[1]
	if v.ID == running || v.PaneID == nil || *v.PaneID != "p9" || v.Desk != "h1" || !strings.Contains(*v.Undelivered, "- f.txt:2-3 [c_1]: why B?") {
		t.Errorf("kept: %+v %q", v, *v.Undelivered)
	}
	waitUntil(t, 5*time.Second, "the next round waits for Finish Review", func() bool { return critCycles(dir) == 2 })
	if _, err := os.Stat(filepath.Join(dir, "shutdown")); err == nil {
		t.Error("its daemon was stopped")
	}
	// a restart's: read back
	again := newCritReviews(b.srv.cfg.StateDir)
	if got := again.views(); len(got) != 1 || got[0].ID != v.ID || *got[0].Undelivered != *v.Undelivered {
		t.Errorf("after a restart: %+v", got)
	}
	if code, out, _ := b.do(t, "DELETE", "/api/crit/"+v.ID, b.token, nil); code != 200 {
		t.Fatalf("Dismiss: %d %s", code, out)
	}
	if got := critViews(b); len(got) != 1 || got[0].ID != running || len(newCritReviews(b.srv.cfg.StateDir).views()) != 0 {
		t.Errorf("after Dismiss: %+v (the review runs on)", got)
	}
	// a file a bridge from before Homes were Desks wrote names the Desk `home`
	os.WriteFile(filepath.Join(b.srv.cfg.StateDir, "crit-undelivered.json"), []byte(`[{"id":"old","paneId":"","home":"h1","url":"","text":"t"}]`), 0o600)
	if got := newCritReviews(b.srv.cfg.StateDir).views(); len(got) != 1 || got[0].Desk != "h1" {
		t.Errorf("an older file: %+v", got)
	}
}

// defaultAgent is a process of the default Claude account (no CLAUDE_CONFIG_DIR), as paneAccount reads it: its pid.
func defaultAgent(t *testing.T) int {
	agent := exec.Command("sleep", "60")
	for _, kv := range os.Environ() {
		if !strings.HasPrefix(kv, "CLAUDE_CONFIG_DIR=") {
			agent.Env = append(agent.Env, kv)
		}
	}
	if err := agent.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { agent.Process.Kill(); agent.Wait() })
	return agent.Process.Pid
}

// A PR's review goes to the worker its to-do item names while it runs and is of the review's account, else to its Desk
// while that runs; else no one.
func TestCritDeliverPR(t *testing.T) {
	if runtime.GOOS != "linux" {
		t.Skip("a pane's Claude account is read from /proc: Linux only")
	}
	b := startBridge(t, Config{Orchestrators: []OrchestratorDef{deskDef(OrchestratorDef{Name: "h1"}, t.TempDir())}}, nil, nil)
	b.world.Add(fakeherdr.Pane{ID: "w1p", Tab: "t9", Workspace: "w1", Agent: "claude", Status: "idle", Name: "w1", Pid: defaultAgent(t)})
	rv := &critReview{critJob: critJob{desk: "h1", url: "https://github.com/o/r/pull/7", worker: "w1", account: accountForConfigDir("", "")}}
	if !b.srv.deliverReview(context.Background(), rv, "my review", false) {
		t.Fatal("the worker didn't take it")
	}
	if p := b.world.Prompts(); len(p) != 1 || p[0].Pane != "w1p" || p[0].Text != "my review" {
		t.Errorf("told %v", p)
	}
	// a round's: back once the worker's turn on it has ended
	ended := make(chan struct{})
	b.world.OnPrompt(func(pane, _ string) { b.world.Set(pane, "working"); <-ended; b.world.Set(pane, "done") })
	back := make(chan bool)
	go func() { back <- b.srv.deliverReview(context.Background(), rv, "round 2", true) }()
	waitUntil(t, 5*time.Second, "the worker is told", func() bool { return len(b.world.Prompts()) == 2 })
	select {
	case <-back:
		t.Error("back before the worker's turn ended")
	case <-time.After(100 * time.Millisecond):
	}
	close(ended)
	if !<-back {
		t.Error("the worker didn't take a round's")
	}
	for _, other := range []critJob{{worker: "w1", account: "/other/.claude/projects"}, {worker: "gone", account: rv.account},
		{paneID: "w1p", account: "/other/.claude/projects"}} {
		other.desk = "h1"
		if b.srv.deliverReview(context.Background(), &critReview{critJob: other}, "my review", true) {
			t.Errorf("taken by %+v: its Desk is stopped", other)
		}
	}
	if len(b.world.Prompts()) != 2 {
		t.Errorf("an agent of another account was told: %v", b.world.Prompts())
	}
}

// A round's comments go to the agent once it works on them: after herdr's stall, Enter again (takeUp); after herdr went
// away mid-turn (a restart: no answer on the wait), a look at the agent. Not taken up: false, so they are kept as
// undelivered and the next round starts.
func TestCritRoundTakenUp(t *testing.T) {
	if runtime.GOOS != "linux" {
		t.Skip("a pane's Claude account is read from /proc: Linux only")
	}
	setup := func(t *testing.T) (b *testBridge, clk *fakeherdr.FakeClock, deliver func() <-chan bool) {
		b = startBridge(t, Config{}, nil, nil)
		clk = fakeherdr.NewFakeClock()
		b.world.SetClock(clk)
		b.world.Add(fakeherdr.Pane{ID: "w1p", Tab: "t9", Workspace: "w1", Agent: "claude", Status: "idle", Name: "w1", Pid: defaultAgent(t)})
		rv := &critReview{critJob: critJob{paneID: "w1p", account: accountForConfigDir("", "")}}
		return b, clk, func() <-chan bool {
			back := make(chan bool, 1)
			go func() { back <- b.srv.deliverReview(context.Background(), rv, "round 2", true) }()
			return back
		}
	}
	endsWithTurn := func(t *testing.T, b *testBridge, back <-chan bool) {
		t.Helper()
		select {
		case <-back:
			t.Fatal("back before its turn ended")
		case <-time.After(100 * time.Millisecond):
		}
		b.world.Set("w1p", "done")
		if !<-back {
			t.Error("not taken")
		}
	}

	t.Run("stalled, then taken up on Enter again: back once its turn ends", func(t *testing.T) {
		b, clk, deliver := setup(t)
		b.world.OnKeys(func(pane string, keys []string) { b.world.Set(pane, "working") })
		back := deliver()
		pass(t, clk, "herdr's stall", 5*time.Second)
		endsWithTurn(t, b, back)
	})
	t.Run("stalled, never taken up: not delivered", func(t *testing.T) {
		_, clk, deliver := setup(t)
		back := deliver()
		pass(t, clk, "herdr's stall", 5*time.Second)
		for range takeUpTries {
			pass(t, clk, "a press's wait", takeUpWait)
		}
		if <-back {
			t.Error("taken, though it never started on it")
		}
	})
	// herdr gone while it holds the prompt's wait (its clock never reaches the stall): the worker's script for the text
	// has run, then the connection drops
	gone := func(t *testing.T, script func(w *fakeherdr.World, pane string)) (*testBridge, <-chan bool) {
		b, _, deliver := setup(t)
		ran := make(chan struct{})
		b.world.OnPrompt(func(pane, _ string) { script(b.world, pane); close(ran) })
		back := deliver()
		select {
		case <-ran:
		case ok := <-back:
			t.Fatalf("back (%v) before the worker was told", ok)
		case <-time.After(5 * time.Second):
			t.Fatal("the worker was never told")
		}
		waitUntil(t, 5*time.Second, "the wait dropped", func() bool { return b.fake.DropRequests() > 0 })
		return b, back
	}
	t.Run("herdr gone mid-turn, the agent on it: back once its turn ends", func(t *testing.T) {
		b, back := gone(t, func(w *fakeherdr.World, pane string) { w.Set(pane, "working") })
		endsWithTurn(t, b, back)
	})
	t.Run("herdr gone, the agent's turn on it over by then: taken", func(t *testing.T) {
		_, back := gone(t, func(w *fakeherdr.World, pane string) { w.Set(pane, "done") }) // a completion, no working seen
		if !<-back {
			t.Error("not taken, though its completion went up")
		}
	})
	t.Run("herdr gone, the agent not on it: not taken", func(t *testing.T) {
		_, back := gone(t, func(*fakeherdr.World, string) {})
		if <-back {
			t.Error("taken by an agent that isn't on it")
		}
	})
}

// One review per checkout: another agent's in it, or another item's of its PR, is refused rather than given the
// running one (whose comments would go to the other).
func TestCritOneReviewPerCheckout(t *testing.T) {
	b, _, repo := critBridge(t, nil)
	b.world.Add(fakeherdr.Pane{ID: "p10", Tab: "t10", Workspace: "w1", Agent: "claude", Status: "idle", Cwd: repo, Pid: defaultAgent(t)})
	b.fake.Emit("pane.created", map[string]any{"pane_id": "p10"})
	waitUntil(t, 5*time.Second, "p10 is in the state", func() bool { return b.srv.client.State().Pane("p10") != nil })
	openCrit(t, b)
	if code, out, _ := b.do(t, "POST", "/api/crit", b.token, []byte(`{"paneId":"p10"}`)); code != 409 || !strings.Contains(out, "review_open") {
		t.Errorf("another agent's in the same checkout: %d %s", code, out)
	}
	// its agent gone (no menu left to stop it from): it gives way
	b.world.Remove("p9")
	b.fake.Emit("pane.closed", map[string]any{"pane_id": "p9"})
	waitUntil(t, 5*time.Second, "p9 is gone", func() bool { return b.srv.client.State().Pane("p9") == nil })
	if code, out, _ := b.do(t, "POST", "/api/crit", b.token, []byte(`{"paneId":"p10"}`)); code != 200 {
		t.Errorf("with the first one's agent gone: %d %s", code, out)
	}
	if v := critViews(b); len(v) != 1 || v[0].PaneID == nil || *v[0].PaneID != "p10" {
		t.Errorf("the State's reviews: %+v", v)
	}
}

// A PR's review runs in the checkout on its branch (its worker's), as an agent's does, so a next round shows what was
// changed there (a stacked one's against its base); one running is given back wherever it runs. With none on its branch:
// TestCritReviewWorktree.
func TestCritPRCheckout(t *testing.T) {
	b, dir, repo := critBridge(t, nil)
	git := func(args ...string) {
		t.Helper()
		if out, err := exec.Command("git", append([]string{"-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.com"}, args...)...).CombinedOutput(); err != nil {
			t.Fatalf("git %v: %v %s", args, err, out)
		}
	}
	parent, _ := filepath.EvalSymlinks(t.TempDir())
	wt := filepath.Join(parent, "r-wt-feat")
	git("remote", "add", "origin", "https://github.com/o/r")
	git("commit", "-q", "--allow-empty", "-m", "base")
	git("worktree", "add", "-q", "-b", "feat", wt)
	bin := t.TempDir()
	os.WriteFile(filepath.Join(bin, "gh"), []byte("#!/bin/sh\necho \"$*\" >> \""+dir+"/gh-runs\"\ncat \""+dir+"/gh-branch\" 2>/dev/null\n"), 0o755)
	t.Setenv("PATH", bin+string(os.PathListSeparator)+os.Getenv("PATH"))
	os.WriteFile(filepath.Join(dir, "gh-branch"), []byte("feat main false\n"), 0o600) // its head and base, not a fork's
	b.world.Add(fakeherdr.Pane{ID: "p21", Tab: "t21", Workspace: "w3", Cwd: repo})    // the main checkout's workspace
	b.world.Add(fakeherdr.Pane{ID: "p20", Tab: "t20", Workspace: "w2", Agent: "claude", Status: "idle", Name: "w1", Cwd: wt, Pid: defaultAgent(t)})
	b.fake.Emit("pane.created", map[string]any{"pane_id": "p20"})
	waitUntil(t, 5*time.Second, "both checkouts are known", func() bool {
		return len(checkoutsOf(b.srv.client.State(), "o", "r")) == 2
	})
	post := func() string {
		t.Helper()
		code, out, _ := b.do(t, "POST", "/api/crit", b.token, []byte(`{"desk":"h1","url":"https://github.com/o/r/pull/7"}`))
		if code != 200 {
			t.Fatalf("POST: %d %s", code, out)
		}
		var res struct{ ID string }
		json.Unmarshal([]byte(out), &res)
		return res.ID
	}
	ranIn := func(want, args string) {
		t.Helper()
		var seen map[string]any
		b0, _ := os.ReadFile(filepath.Join(dir, "seen.json"))
		json.Unmarshal(b0, &seen)
		if seen["cwd"] != want || fmt.Sprint(seen["args"]) != args {
			t.Errorf("crit ran in %v as %v, want %s as %s", seen["cwd"], seen["args"], want, args)
		}
	}
	id := post()
	ranIn(wt, "[--no-open]")
	os.Remove(filepath.Join(dir, "gh-branch")) // its branch no longer told: the running one still
	if again := post(); again != id {
		t.Errorf("asked again: %s, not the running %s", again, id)
	}
	if runs, _ := os.ReadFile(filepath.Join(dir, "gh-runs")); strings.Count(string(runs), "\n") != 1 || !strings.Contains(string(runs), "pr view https://github.com/o/r/pull/7") {
		t.Errorf("gh ran as %q", runs)
	}
	stop := func(id string) {
		b.do(t, "DELETE", "/api/crit/"+id, b.token, nil)
		waitUntil(t, 5*time.Second, "it has ended", func() bool { return len(critViews(b)) == 0 })
	}
	stop(id)
	// a stacked PR's: against its base
	os.WriteFile(filepath.Join(dir, "gh-branch"), []byte("feat parent false\n"), 0o600)
	id = post()
	ranIn(wt, "[--no-open --base-branch parent]")
	stop(id)
	// gh can't say its branches: which checkout, which commits? None
	os.Remove(filepath.Join(dir, "gh-branch"))
	if code, out, _ := b.do(t, "POST", "/api/crit", b.token, []byte(`{"desk":"h1","url":"https://github.com/o/r/pull/7"}`)); code != 502 || !strings.Contains(out, "gh_failed") {
		t.Errorf("gh failing: %d %s", code, out)
	}
}

// A PR with no checkout on its branch (two stacked PRs in one worktree, say) is reviewed in a worktree of the bridge's,
// next to its repo's checkout, detached at the branch's latest commit: the local one (a worker's commits, unpushed) unless
// origin's is ahead; against the PR's base. It moves there again as comments change (a worker's reply) and before each
// next round, and goes with the review. A dir in its place that isn't one is never touched; a fork's PR's is origin's
// refs/pull/<n>/head.
func TestCritReviewWorktree(t *testing.T) {
	b, dir, repo := critBridge(t, func(c *critReviews) { c.settle, c.look = 10*time.Millisecond, 0 })
	tmp, _ := filepath.EvalSymlinks(t.TempDir())
	origin := filepath.Join(tmp, "o", "r.git") // its last two parts name o/r, as a github.com url's do
	git := func(dir string, args ...string) string {
		t.Helper()
		out, err := exec.Command("git", append([]string{"-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.com"}, args...)...).Output()
		if err != nil {
			t.Fatalf("git %v: %v", args, err)
		}
		return strings.TrimSpace(string(out))
	}
	os.MkdirAll(origin, 0o700)
	git(origin, "init", "-q", "--bare")
	git(repo, "remote", "add", "origin", origin)
	git(repo, "commit", "-q", "--allow-empty", "-m", "base")
	main := git(repo, "symbolic-ref", "--short", "HEAD")
	base := git(repo, "rev-parse", "HEAD")
	commit := func(parent, msg string) string {
		return git(repo, "commit-tree", "-p", parent, "-m", msg, parent+"^{tree}")
	}
	c1 := commit(base, "feat")
	git(repo, "update-ref", "refs/heads/feat", c1)
	git(repo, "push", "-q", "origin", main, "feat")
	bin := t.TempDir()
	os.WriteFile(filepath.Join(bin, "gh"), []byte("#!/bin/sh\ncase \"$*\" in\n"+
		"\"pr view https://github.com/o/r/pull/7 \"*) echo \"feat "+main+" false\";;\n"+
		"\"pr view https://github.com/o/r/pull/8 \"*) echo \"feat2 feat false\";;\n"+
		"\"pr view https://github.com/o/r/pull/9 \"*) echo \"theirs "+main+" true\";;\nesac\n"), 0o755)
	t.Setenv("PATH", bin+string(os.PathListSeparator)+os.Getenv("PATH"))
	b.world.Add(fakeherdr.Pane{ID: "p21", Tab: "t21", Workspace: "w3", Cwd: repo}) // the checkout, on main, now that it has a commit
	b.fake.Emit("pane.created", map[string]any{"pane_id": "p21"})
	waitUntil(t, 5*time.Second, "the checkout is known", func() bool { return len(checkoutsOf(b.srv.client.State(), "o", "r")) == 1 })
	var opened string // the last one's link for its tab
	post := func(n string) (int, string) {
		code, out, _ := b.do(t, "POST", "/api/crit", b.token, []byte(`{"desk":"h1","url":"https://github.com/o/r/pull/`+n+`"}`))
		var res struct{ ID, Open string }
		json.Unmarshal([]byte(out), &res)
		opened = res.Open
		if code != 200 {
			return code, out
		}
		return code, res.ID
	}
	wt := reviewWorktreeDir(repo, "7")
	code, id := post("7")
	if code != 200 {
		t.Fatalf("POST: %d %s", code, id)
	}
	var seen map[string]any
	b0, _ := os.ReadFile(filepath.Join(dir, "seen.json"))
	json.Unmarshal(b0, &seen)
	if seen["cwd"] != wt || fmt.Sprint(seen["args"]) != "[--no-open --base-branch "+main+"]" {
		t.Fatalf("crit ran in %v as %v", seen["cwd"], seen["args"])
	}
	at := func() string {
		out, _ := exec.Command("git", "-C", wt, "rev-parse", "HEAD").Output()
		return strings.TrimSpace(string(out))
	}
	if got := at(); got != c1 || git(wt, "status", "--short", "--branch") != "## HEAD (no branch)" {
		t.Errorf("its worktree is at %s (%s), want %s detached", got, git(wt, "status", "--short", "--branch"), c1)
	}
	daemon, _ := os.ReadFile(filepath.Join(dir, "daemon"))
	port, _, _ := strings.Cut(string(daemon), " ")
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
	git(repo, "update-ref", "refs/heads/feat", c2)
	waitUntil(t, 5*time.Second, "the bridge listens to its comments", func() bool { return reply() > 0 })
	waitUntil(t, 5*time.Second, "it moves to the commit", func() bool { return at() == c2 })
	// someone pushed past it: the next round is on origin's, before it starts
	c3 := commit(c2, "pushed by someone")
	git(repo, "push", "-q", "origin", c3+":refs/heads/feat")
	http.Post("http://127.0.0.1:"+port+"/api/finish", "", nil)
	waitUntil(t, 5*time.Second, "the next round waits for Finish Review", func() bool { return critCycles(dir) == 2 })
	if got := at(); got != c3 {
		t.Errorf("the next round's: at %s, want origin's %s", got, c3)
	}
	// no one took its comments (the Desk is stopped): kept, telling to commit on the branch, not to push
	if v := critViews(b); len(v) != 2 || v[1].Undelivered == nil || !strings.Contains(*v[1].Undelivered, "Commit your fixes on the branch feat before you answer") {
		t.Errorf("the State's reviews: %+v", v)
	}
	// its page's bar: the commit it shows and its branch's latest; pushed past it mid-round, it says so, and its button
	// moves it there
	tab, err := noRedirect.Get(b.http.URL + opened)
	if err != nil || len(tab.Cookies()) != 1 {
		t.Fatalf("the tab's code: %v", err)
	}
	tab.Body.Close()
	ck, page := tab.Cookies()[0].Value, "/crit/"+id+"/"
	bar := func(method, p string) string {
		t.Helper()
		_, out := critGet(t, b, method, page+p, ck)
		return out
	}
	if got := bar("GET", ".yoicks/head"); got != `{"ok":true,"shown":"`+c3+`","latest":"`+c3+`"}` {
		t.Errorf("on its branch's latest: %s", got)
	}
	c4 := commit(c3, "pushed mid-round")
	git(repo, "push", "-q", "origin", c4+":refs/heads/feat")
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
	critGet(t, b, "GET", page, ck) // its reload
	if got := bar("GET", ".yoicks/head"); got != `{"ok":true,"shown":"`+c4+`","latest":"`+c4+`"}` {
		t.Errorf("reloaded: %s", got)
	}
	if code, _ := critGet(t, b, "GET", page+".yoicks/head", ""); code != 404 {
		t.Errorf("without its cookie: %d", code)
	}

	// it goes with the review
	b.do(t, "DELETE", "/api/crit/"+id, b.token, nil)
	waitUntil(t, 5*time.Second, "its worktree is gone", func() bool { _, err := os.Stat(wt); return os.IsNotExist(err) })
	if list := git(repo, "worktree", "list"); strings.Contains(list, wt) {
		t.Errorf("still listed: %s", list)
	}

	// a dir in its place that isn't one of its worktrees: no review, the dir as it was
	git(repo, "update-ref", "refs/heads/feat2", commit(c3, "upper"))
	in := reviewWorktreeDir(repo, "8")
	os.Mkdir(in, 0o700)
	os.WriteFile(filepath.Join(in, "mine"), []byte("x"), 0o600)
	if code, out := post("8"); code != 502 || !strings.Contains(out, "in the way") {
		t.Errorf("a dir in the way: %d %s", code, out)
	}
	if b, err := os.ReadFile(filepath.Join(in, "mine")); err != nil || string(b) != "x" {
		t.Errorf("the dir in the way was touched: %v", err)
	}
	// nor the user's own clean, detached worktree there, nor a symlink to one: never checked out over, nor removed
	os.RemoveAll(in)
	mine := filepath.Join(tmp, "mine")
	git(repo, "worktree", "add", "-q", "--detach", mine, base)
	os.WriteFile(filepath.Join(mine, ".env"), []byte("x"), 0o600) // untracked: what a removal would take
	os.WriteFile(filepath.Join(repo, ".git", "info", "exclude"), []byte(".env\n"), 0o600)
	for _, place := range []func(){
		func() { os.Symlink(mine, in) },
		func() { os.Remove(in); git(repo, "worktree", "move", mine, in); mine = in },
	} {
		place()
		if code, out := post("8"); code != 502 || !strings.Contains(out, "in the way") {
			t.Errorf("the user's worktree in the way: %d %s", code, out)
		}
		if got := git(mine, "rev-parse", "HEAD"); got != base {
			t.Errorf("the user's worktree was moved to %s", got)
		}
		if _, err := os.Stat(filepath.Join(mine, ".env")); err != nil {
			t.Errorf("the user's worktree was removed: %v", err)
		}
	}
	// a fork's PR: origin's refs/pull/<n>/head, in a worktree a review of this bridge left (its lock's reason: taken, moved
	// there)
	git(repo, "push", "-q", "origin", c1+":refs/pull/9/head")
	left := reviewWorktreeDir(repo, "9")
	git(repo, "worktree", "add", "-q", "--lock", "--reason", b.srv.crits.owner, "--detach", left, base)
	code, id = post("9")
	if code != 200 {
		t.Fatalf("a fork's: %d %s", code, id)
	}
	if got, _ := exec.Command("git", "-C", left, "rev-parse", "HEAD").Output(); strings.TrimSpace(string(got)) != c1 {
		t.Errorf("a fork's PR at %s, want %s", got, c1)
	}
	b.do(t, "DELETE", "/api/crit/"+id, b.token, nil)
	waitUntil(t, 5*time.Second, "its worktree is gone", func() bool { _, err := os.Stat(left); return os.IsNotExist(err) })
}

// A round's message says where the next round looks: the checkout as it is then (on a branch its Approve pushes, its
// fixes committed first and not pushed till then; elsewhere committed or not, as crit's page opens on All there), or a
// review worktree's branch as committed (a fork's PR's as pushed).
func TestCritNext(t *testing.T) {
	checkout := critJob{dir: "/r", args: []string{"--no-open"}}
	if got := critNext(checkout, "feat"); got != "Make your changes in /r and commit them before you answer, with the commit's hash in "+
		"your answer: the next round shows the checkout as it is then. Don't push: my Approve is the go-ahead." {
		t.Errorf("a checkout's on a branch of its own: %q", got)
	}
	if got := critNext(checkout, ""); got != "Make your changes in /r: the next round shows it as it is then, committed or not. Don't push." {
		t.Errorf("a checkout's with no branch to push: %q", got)
	}
	pr := critJob{dir: "/r-wt-review-7", args: []string{"--no-open"}, wtRepo: "/r", prNum: "7", branch: "feat"}
	if got := critNext(pr, "feat"); got != "Commit your fixes on the branch feat before you answer, with the commit's hash in your answer: the "+
		"review shows that branch's latest commit (in this repository, or origin's if newer), and moves to it as you answer. "+
		"Don't push: my Approve is the go-ahead." {
		t.Errorf("a PR's in a review worktree: %q", got)
	}
	pr.branch = ""
	if got := critNext(pr, ""); got != "Push your fixes to the PR's branch before you answer, with the commit's hash in your answer: the "+
		"review shows the PR as pushed, and moves to it as you answer." {
		t.Errorf("a fork's PR: %q", got)
	}
}

// An Approve is the go-ahead to commit what is left and push the checkout's branch to origin, only where there is one
// to push; else it only says approved.
func TestCritApproved(t *testing.T) {
	j := critJob{dir: "/r", of: "x"}
	head := "My review of x in crit (yoicks sent it at Finish Review): approved."
	if got := critApproved(j, ""); got != head {
		t.Errorf("none to push: %q", got)
	}
	if got := critApproved(j, "feat/a"); got != head+" That is your go-ahead, don't ask: commit anything left in /r, push it with "+
		"`git push origin feat/a`, and tell me the hash you pushed. Nothing more: no merge, no force push, no other branch or remote." {
		t.Errorf("feat/a: %q", got)
	}
	// a name a shell wouldn't take as it is: one word, quoted
	if got := critApproved(j, "it's+$(x)"); !strings.Contains(got, "`git push origin 'it'\\''s+$(x)'`") {
		t.Errorf("a name to quote: %q", got)
	}
	// a review worktree's (the bridge's): the branch, wherever the agent works on it
	if got := critApproved(critJob{dir: "/r-wt-review-7", wtRepo: "/r", of: "x"}, "feat"); got != head+" That is your go-ahead, don't ask: "+
		"commit anything left on feat, push it with `git push origin feat`, and tell me the hash you pushed. Nothing more: no merge, "+
		"no force push, no other branch or remote." {
		t.Errorf("a review worktree's: %q", got)
	}
}

// What an Approve pushes: the checkout's branch, never origin's default (main or master while origin/HEAD isn't set), a
// detached HEAD or a name git push would read as a forced refspec; a review worktree's: its PR's branch.
func TestPushBranch(t *testing.T) {
	repo := t.TempDir()
	git := func(args ...string) {
		t.Helper()
		if out, err := exec.Command("git", append([]string{"-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.com"}, args...)...).CombinedOutput(); err != nil {
			t.Fatalf("git %v: %v %s", args, err, out)
		}
	}
	git("init", "-q")
	git("commit", "-q", "--allow-empty", "-m", "base")
	on := func(branch string) critJob {
		t.Helper()
		git("checkout", "-q", "-B", branch)
		return critJob{dir: repo, args: []string{"--no-open"}}
	}
	for branch, want := range map[string]string{"feat/a-1.2": "feat/a-1.2", "main": "", "master": "", "trunk": "trunk", "a$(b)+c": "a$(b)+c", "+x": ""} {
		if got := pushBranch(on(branch)); got != want {
			t.Errorf("on %s with no origin/HEAD: %q, want %q", branch, got, want)
		}
	}
	git("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/trunk")
	for branch, want := range map[string]string{"trunk": "", "main": "main", "side": "side"} {
		if got := pushBranch(on(branch)); got != want {
			t.Errorf("on %s with origin's default trunk: %q, want %q", branch, got, want)
		}
	}
	git("checkout", "-q", "--detach")
	if got := pushBranch(critJob{dir: repo, args: []string{"--no-open"}}); got != "" {
		t.Errorf("a detached HEAD: %q", got)
	}
	// a review worktree of the bridge's (detached): its PR's branch; none for a fork's, nor one git push would misread
	for branch, want := range map[string]string{"feat": "feat", "": "", "+x": "", "-x": ""} {
		if got := pushBranch(critJob{dir: repo, args: []string{"--no-open"}, wtRepo: repo, branch: branch}); got != want {
			t.Errorf("a review worktree's on %q: %q, want %q", branch, got, want)
		}
	}
}

// A review of no Desk configured (an agent no Desk's account has, a Desk since taken out) shows on the first one.
func TestCritViewsDesk(t *testing.T) {
	c := newCritReviews("")
	c.undelivered = []critUndelivered{{ID: "a", Desk: ""}, {ID: "b", Desk: "gone"}, {ID: "c", Desk: "h2"}}
	var desks []string
	for _, v := range c.views("h1", "h2") {
		desks = append(desks, v.Desk)
	}
	if !slices.Equal(desks, []string{"h1", "h1", "h2"}) {
		t.Errorf("desks %v", desks)
	}
}

func TestCritMessage(t *testing.T) {
	head := "My review of x in crit (yoicks sent it at Finish Review)"
	if got := critMessage("x", "s1", "Next.", nil); got != head+": no open comments." {
		t.Errorf("none: %q", got)
	}
	reply := "crit comment --session s1 --author '<your name>'"
	want := head + ": 1 comment.\n- a.go:4 [c_1]: one\n" +
		"Next. Answer each in crit, not here: `" + reply + " --reply-to <id> '<what you did, or why not>'` (several at once: `" + reply +
		` --json --file <a file of [{"reply_to": "<id>", "body": "…"}]>` + "`). Leave resolving them to me. " +
		"Don't run `crit` itself, nor `crit share` or `crit push`: yoicks starts the next round in my tab."
	if got := critMessage("x", "s1", "Next.", []critComment{{ID: "c_1", Scope: "line", Path: "a.go", Start: 4, End: 4, Body: " one "}}); got != want {
		t.Errorf("got  %q\nwant %q", got, want)
	}
}

// A start answers once crit's review is ready (its /api/session no longer 503: a PR's fetch), so the page opens on it.
func TestCritWaitsForItsReview(t *testing.T) {
	t.Setenv("FAKE_CRIT_SLOW", "1")
	b, _, _ := critBridge(t, nil)
	began := time.Now()
	path, ck := openCrit(t, b)
	if took := time.Since(began); took < 600*time.Millisecond {
		t.Errorf("answered after %s, before its review was ready", took)
	}
	if code, out := critGet(t, b, "GET", path+"api/session", ck); code != 200 || out != `{"mode":"git"}` {
		t.Errorf("its review: %d %s", code, out)
	}
}

// A review no page looks at is stopped after critIdle; one with a request in flight (its page's event stream) isn't.
func TestCritIdle(t *testing.T) {
	idle := 200 * time.Millisecond
	b, _, _ := critBridge(t, func(c *critReviews) { c.idle = idle })
	path, ck := openCrit(t, b)
	req, _ := http.NewRequest("GET", b.http.URL+path+"api/events", nil)
	req.AddCookie(&http.Cookie{Name: critCookie, Value: ck})
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	line, _ := bufio.NewReader(res.Body).ReadString('\n')
	if line != "data: hi\n" {
		t.Errorf("the event stream: %q", line)
	}
	time.Sleep(4 * idle)
	if code, _ := critGet(t, b, "GET", path, ck); code != 200 {
		t.Fatalf("stopped while its page was open: %d", code)
	}
	res.Body.Close()
	// (not by asking for its page: a request is what keeps it)
	waitUntil(t, 5*time.Second, "the idle review is stopped", func() bool { b.srv.crits.mu.Lock(); defer b.srv.crits.mu.Unlock(); return len(b.srv.crits.byID) == 0 })
}

// The bridge's stop ends its reviews.
func TestCritStopAll(t *testing.T) {
	b, _, _ := critBridge(t, nil)
	openCrit(t, b)
	b.srv.crits.mu.Lock()
	var rv *critReview
	for _, r := range b.srv.crits.byID {
		rv = r
	}
	b.srv.crits.mu.Unlock()
	b.srv.crits.stopAll()()
	select {
	case <-rv.done:
	default:
		t.Fatal("crit still runs")
	}
}

func TestCritRefusals(t *testing.T) {
	b, dir, _ := critBridge(t, nil)
	b.world.Add(fakeherdr.Pane{ID: "p8", Tab: "t8", Workspace: "w1", Agent: "claude", Status: "idle", Cwd: t.TempDir(), Pid: os.Getpid()})
	b.fake.Emit("pane.created", map[string]any{"pane_id": "p8"})
	waitUntil(t, 5*time.Second, "p8 is in the state", func() bool { return b.srv.client.State().Pane("p8") != nil })
	for _, c := range []struct {
		body string
		code int
		what string
	}{
		{`{"paneId":"nope"}`, 404, "not_found"},
		{`{"paneId":"p3"}`, 404, "not_found"}, // a shell
		{`{"paneId":"p8"}`, 400, "not_a_repo"},
		{`{"desk":"nope","url":"https://github.com/o/r/pull/1"}`, 404, "not_found"},
		{`{"desk":"h1","url":"https://example.com/o/r/pull/1"}`, 400, "invalid_params"},
		{`{"desk":"h1","url":"https://github.com/o/r/pull/1"}`, 404, "no_checkout"},
		{`{"home":"h1","url":"https://github.com/o/r/pull/1"}`, 404, "no_checkout"}, // an app from before Homes were Desks
	} {
		if code, out, _ := b.do(t, "POST", "/api/crit", b.token, []byte(c.body)); code != c.code || !strings.Contains(out, c.what) {
			t.Errorf("%s: %d %s", c.body, code, out)
		}
	}
	t.Setenv("FAKE_CRIT_FAIL", "1")
	if code, out, _ := b.do(t, "POST", "/api/crit", b.token, []byte(`{"paneId":"p9"}`)); code != 502 || !strings.Contains(out, "not in a version-controlled repository") {
		t.Errorf("crit failing: %d %s", code, out)
	}
	if _, err := os.Stat(filepath.Join(dir, "seen.json")); err != nil {
		t.Error("crit didn't run")
	}
	// one that ends right after saying where it listens (a PR it couldn't fetch): its error, and the daemon it started stopped
	t.Setenv("FAKE_CRIT_FAIL", "")
	t.Setenv("FAKE_CRIT_FAIL_AFTER_START", "1")
	if code, out, _ := b.do(t, "POST", "/api/crit", b.token, []byte(`{"paneId":"p9"}`)); code != 502 || !strings.Contains(out, "could not fetch the pull request") {
		t.Errorf("crit ending as it starts: %d %s", code, out)
	}
	waitUntil(t, 5*time.Second, "the daemon it started is stopped", func() bool { _, err := os.Stat(filepath.Join(dir, "shutdown")); return err == nil })
	none := startBridge(t, Config{}, nil, func(s *server) { s.crits.bin = "" })
	if code, out, _ := none.do(t, "POST", "/api/crit", none.token, []byte(`{"paneId":"p9"}`)); code != 404 || !strings.Contains(out, "crit_missing") {
		t.Errorf("without crit: %d %s", code, out)
	}
}

func TestCritStartLine(t *testing.T) {
	for line, want := range map[string][]string{
		"Started crit daemon at http://localhost:39829 (session b74b5dfc421b, PID 3804970)\n": {"Started", "39829", "b74b5dfc421b", "3804970"},
		"Connected to crit daemon at http://localhost:4100 (session b74b5dfc421b)\n":          {"Connected to", "4100", "b74b5dfc421b", ""},
		"Error: not in a version-controlled repository\n":                                     nil,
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

// checkoutsOf finds a repo's checkouts by their origin, whatever its host's name.
func TestCheckoutsOf(t *testing.T) {
	mk := func(origin string) string {
		d := t.TempDir()
		exec.Command("git", "-C", d, "init", "-q").Run()
		exec.Command("git", "-C", d, "remote", "add", "origin", origin).Run()
		return d
	}
	a, b2, c := mk("git@gh-alias:O/R.git"), mk("https://github.com/o/other"), mk("https://github.com/o/r")
	ws := func(dir string, linked bool) *WorkspaceNode {
		return &WorkspaceNode{Worktree: &WorktreeInfo{RepoKey: dir, CheckoutPath: dir, IsLinkedWorktree: linked}}
	}
	st := &State{Workspaces: []*WorkspaceNode{ws(c, true), ws(a, false), ws(b2, false), ws(a, false), {}}}
	var got []string
	for _, w := range checkoutsOf(st, "o", "r") {
		got = append(got, w.CheckoutPath)
	}
	if !slices.Equal(got, []string{a, c}) {
		t.Errorf("got %v, want %v", got, []string{a, c})
	}
}

// A start that fails after crit's start line (its review never ready: the deadline's SIGTERM, on which a crit may end
// with 0) hands nothing over: the user never had the review.
func TestCritFailedStartHandsNothingOver(t *testing.T) {
	t.Setenv("FAKE_CRIT_NEVER_READY", "1")
	t.Setenv("FAKE_CRIT_TERM_EXIT0", "1")
	var ended atomic.Int32 // ended's last step (after any hand-over): its change to the State; a failed start has no other
	b, _, _ := critBridge(t, func(c *critReviews) {
		c.startTimeout = 500 * time.Millisecond
		changed := c.onChange
		c.onChange = func() { ended.Add(1); changed() }
	})
	if code, out, _ := b.do(t, "POST", "/api/crit", b.token, []byte(`{"paneId":"p9"}`)); code != 502 || !strings.Contains(out, "didn't start within") {
		t.Fatalf("POST: %d %s", code, out)
	}
	waitUntil(t, 10*time.Second, "its crit has ended", func() bool { return ended.Load() > 0 })
	if p := b.world.Prompts(); len(p) != 0 {
		t.Errorf("told: %v", p)
	}
	if v := critViews(b); len(v) != 0 {
		t.Errorf("kept: %+v", v)
	}
}

// The ref a review worktree takes of a branch: the local one where it has origin's, else origin's (behind, apart, or
// none here); origin's fetched whatever the clone's refspec (a single-branch clone tracks no other), no FETCH_HEAD written.
func TestNewerRef(t *testing.T) {
	tmp, _ := filepath.EvalSymlinks(t.TempDir())
	git := func(dir string, args ...string) string {
		t.Helper()
		out, err := exec.Command("git", append([]string{"-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.com"}, args...)...).Output()
		if err != nil {
			t.Fatalf("git %v: %v", args, err)
		}
		return strings.TrimSpace(string(out))
	}
	origin, full, single := filepath.Join(tmp, "o.git"), filepath.Join(tmp, "full"), filepath.Join(tmp, "single")
	git(tmp, "init", "-q", "--bare", origin)
	git(tmp, "clone", "-q", origin, full)
	git(full, "commit", "-q", "--allow-empty", "-m", "base")
	main := git(full, "symbolic-ref", "--short", "HEAD")
	commit := func(dir, parent, msg string) string {
		return git(dir, "commit-tree", "-p", parent, "-m", msg, parent+"^{tree}")
	}
	c1 := commit(full, "HEAD", "c1")
	git(full, "push", "-q", "origin", "HEAD:refs/heads/"+main, c1+":refs/heads/b")
	git(tmp, "clone", "-q", "--single-branch", "-b", main, origin, single)
	want := func(name, ref, commit string) {
		t.Helper()
		gotRef, gotCommit, err := newerRef(context.Background(), single, "b")
		if err != nil || gotRef != ref || gotCommit != commit {
			t.Errorf("%s: %s %s %v, want %s %s", name, gotRef, gotCommit, err, ref, commit)
		}
	}
	want("only on origin, a single-branch clone", "origin/b", c1)
	if _, err := os.Stat(filepath.Join(single, ".git", "FETCH_HEAD")); err == nil {
		t.Error("FETCH_HEAD written")
	}
	git(single, "branch", "b", c1)
	want("the same", "b", c1)
	c2 := commit(full, c1, "c2")
	git(full, "push", "-q", "origin", c2+":refs/heads/b")
	want("the local one behind", "origin/b", c2)
	c3 := commit(single, c2, "c3")
	git(single, "branch", "-f", "b", c3)
	want("the local one ahead (work here, unpushed)", "b", c3)
	git(single, "branch", "-f", "b", commit(single, c1, "elsewhere"))
	want("apart (a stale branch of that name)", "origin/b", c2)
	if _, _, err := newerRef(context.Background(), single, "none"); err == nil {
		t.Error("a branch nowhere: no error")
	}
}
