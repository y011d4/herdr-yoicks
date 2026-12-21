// Package fakecrit is a test binary as the crit (github.com/tomasz-tomczyk/crit) internal/review runs: a test package
// calls Main from its init, and a review whose crit is os.Args[0], with YOICKS_TEST_FAKE_CRIT=fg, runs it. As the real
// one, a `crit` that starts a daemon in a session of its own, says where it listens on stderr, and waits for the review
// to finish; SIGTERM'd, it stops the daemon it started. What it saw (its args, dir, crit's env) goes into FAKE_CRIT_DIR.
package fakecrit

import (
	"bufio"
	"cmp"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
)

// Main is the fake crit, when the process is one: it never returns then.
func Main() {
	switch os.Getenv("YOICKS_TEST_FAKE_CRIT") {
	case "fg":
		foreground()
	case "daemon":
		daemon()
	}
}

// a finished round's open comments, as `crit comments --json` gives them
const comments = `[{"scope":"review","id":"r_1","start_line":0,"end_line":0,"body":"overall: fine"},` +
	`{"scope":"line","path":"f.txt","id":"c_1","start_line":2,"end_line":3,"body":"why B?\nsecond line",` +
	`"replies":[{"id":"rp_1","author":"agent","body":"it marks\nthe header"},{"id":"rp_2","author":"","body":"still?"}]},` +
	`{"scope":"file","path":"g.go","id":"c_2","start_line":0,"end_line":0,"body":"split this file"}]`

// A round's client: the first starts the daemon, `--session fake` connects to it (crit's next round); each waits for
// Finish Review and ends with 0, `approved: true` (its daemon then stopped, as crit does) once FAKE_CRIT_DIR/approve is
// there, else `approved: false`. Each run's args go on a line of FAKE_CRIT_DIR/runs.
func foreground() {
	dir := os.Getenv("FAKE_CRIT_DIR")
	cwd, _ := os.Getwd()
	if len(os.Args) > 1 && os.Args[1] == "--version" { // crit 0.23.2's, or FAKE_CRIT_VERSION's
		fmt.Printf("crit %s (2026-01-01, 0123abc)\nInline code review for AI agent workflows\n", cmp.Or(os.Getenv("FAKE_CRIT_VERSION"), "0.23.2"))
		os.Exit(0)
	}
	if len(os.Args) > 1 && os.Args[1] == "comments" { // crit comments --json --session <id>: only while its daemon runs
		b, _ := json.Marshal(map[string]any{"args": os.Args[1:], "cwd": cwd})
		os.WriteFile(filepath.Join(dir, "comments-seen.json"), b, 0o600)
		if _, err := os.Stat(filepath.Join(dir, "shutdown")); err == nil {
			fmt.Fprintln(os.Stderr, "no active review session fake")
			os.Exit(1)
		}
		fmt.Print(comments)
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
		if n, _ := strconv.Atoi(pid); syscall.Kill(n, 0) == nil {
			fmt.Fprintf(os.Stderr, "Connected to crit daemon at http://localhost:%s (session fake)\n", port)
		} else { // its daemon's pid gone (a crash): crit starts another from what it stored, on a port of its own, never
			// asking what answers on the old one (crit 0.23.2)
			port, pid = startDaemon(dir)
			fmt.Fprintf(os.Stderr, "Restarted crit daemon at http://localhost:%s (session fake, PID %s)\n", port, pid)
		}
	} else {
		seen := map[string]any{"args": os.Args[1:], "cwd": cwd}
		for _, k := range []string{"CRIT_SHARE_URL", "CRIT_HOST", "CRIT_PORT", "CRIT_PUBLIC_URL", "CRIT_NO_UPDATE_CHECK", "CLAUDE_CONFIG_DIR"} {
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
		port, pid = startDaemon(dir)
		fmt.Fprintf(os.Stderr, "Started crit daemon at http://localhost:%s (session fake, PID %s)\n", port, pid)
		if os.Getenv("FAKE_CRIT_FAIL_AFTER_START") != "" { // a PR it can't fetch: its daemon left to whom started it
			fmt.Fprintln(os.Stderr, "Error: could not fetch the pull request")
			os.Exit(1)
		}
	}
	res, err := http.Get("http://127.0.0.1:" + port + "/api/review-cycle") // until Finish Review
	if err != nil {                                                        // its daemon gone meanwhile (a crash): crit 0.23.2 ends so
		fmt.Fprintf(os.Stderr, "Error: could not reach crit daemon on port %s: %s\n", port, err)
		os.Exit(1)
	}
	io.Copy(os.Stdout, res.Body)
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

// startDaemon starts the daemon in a session of its own, which the client that started it stops at a SIGTERM (as crit's
// does): where it listens, and its pid.
func startDaemon(dir string) (port, pid string) {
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
	return port, pid
}

func daemon() {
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
	if os.Getenv("FAKE_CRIT_NEVER_READY") != "" || os.Getenv("FAKE_CRIT_FAIL_AFTER_START") != "" { // a PR whose fetch never ends, or failed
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
		w.Header().Set("Referrer-Policy", "origin") // the bridge's stands, not a second value
		w.Header().Set("X-Content-Type-Options", "nosniff")
		if b, err := os.ReadFile(filepath.Join(dir, "page")); err == nil { // another page than the one it started with
			w.Write(b)
			return
		}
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
	go func() { // one its client never stopped (killed before it could) ends with its test
		for ; ; time.Sleep(time.Second) {
			if _, err := os.Stat(dir); err != nil {
				os.Exit(0)
			}
		}
	}()
	sig := make(chan os.Signal, 1)
	signal.Notify(sig, syscall.SIGTERM)
	go func() { <-sig; os.Exit(0) }()
	http.Serve(ln, mux)
}
