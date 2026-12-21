// Package review is a diff review in crit (github.com/tomasz-tomczyk/crit), when it is on PATH: a Job is what a review
// is of and for, Reviews the ones running. An agent's review runs `crit --no-open` in its checkout (its uncommitted
// changes and its branch against its base); a Desk's to-do PR's (PRJob) the same in a checkout on the PR's branch (its
// worker's: each round shows what was changed there, as crit's next round reads a checkout again) or else in a worktree
// of the bridge's own next to its repo (worktree.go), detached at the branch's latest commit and moved there again before
// each round and as comments change (a worker's replies): crit re-reads it and moves the comments by its diff, which
// `crit --pr` never does (it keeps the head it fetched at its start). Open gives back the one running for the same, and
// its page is served under /crit/<id>/ (Serve, proxy.go). The app opens it in a tab of its own; the State's
// `critReviews` (Views) says which run.
//
// crit is a page on 127.0.0.1 with no auth of its own: it checks that the Host is a loopback one (the proxy sends
// its own) and that a browser's write is same-origin (it is: the app's). Its page fetches /api/… from the root: a
// script put first in its <head> (critShim) prefixes those with /crit/<id>. A tab can't carry the bearer token, and
// one an installed app opens may be in a browser with another cookie jar: so the POST, which needs the token, answers
// a one-time code (Code: /crit/<id>/?code=…, two minutes), which the tab's first request trades for a cookie for that
// path alone (HttpOnly, SameSite=Lax: a tab opened from another app is a cross-site navigation), the code then gone
// from its address. A review runs under the account of whom it is for (the pane's, the Desk's), refused in a dir whose
// direnv says another, as `agent start` is.
//
// It goes in rounds, as crit's own loop with an agent does (its /crit skill): a `crit` client waits for Finish Review
// and ends there; with comments left open crit's daemon stays, its page "waiting for your agent", and the comments
// (`crit comments --json`, crit's handoff for agents) go as a message to whom the review is for (Deliver): the
// agent its review was started on; for a PR, the worker its to-do item names, else its Desk. The message says to answer
// each in crit (`crit comment --session <its session> --reply-to <id>`, which reaches the daemon from any dir), the
// fixes on a branch its Approve pushes committed first, unpushed till then (critNext), and once
// that agent's turn on it has ended the next round's client runs (`crit --session <it>`, crit's next_command):
// the page shows the new round, the threads carried forward with their replies. One no one could take stays for the
// app (`undelivered`, to copy; kept in <state>/crit-undelivered.json until dismissed) and the next round starts at once.
// It ends at an Approve (no comment open: crit's client stops its daemon itself; its message is the go-ahead to push the
// checkout's branch, when it has one of its own: critApproved), at Stop, once left alone for critIdle
// (no request in flight, so an open page, whose event stream is one, keeps it), or with the bridge: the daemon its first
// client started is stopped (its /api/shutdown?pid=, as `crit stop` does). One that joined a daemon already
// running (the agent's own `crit`) never stops it, nor hands its review over (that crit gets it). Never shared:
// CRIT_SHARE_URL is empty (crit's off switch), the proxy refuses /api/share* and /api/auth/*, the message says never
// to `crit share` or `crit push`, and nothing is pushed to GitHub here (an agent told to at an Approve does, itself).
package review

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"debug/buildinfo"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/http/httputil"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"

	"github.com/y011d4/herdr-yoicks/internal/account"
	"github.com/y011d4/herdr-yoicks/internal/fsx"
	"github.com/y011d4/herdr-yoicks/internal/model"
)

// Logf is where the package's log lines go: ids, dirs, ports and commits, never a comment's text (workers read the log).
var Logf = log.Printf

// critLogf logs a line of the reviews' with its time (bridge.log's lines have none), so a review's lines are its timeline.
func critLogf(format string, a ...any) {
	Logf("[crit] "+time.Now().Format(time.RFC3339)+" "+format, a...)
}

var (
	// how long a review no page looks at lives on (Reviews.idle's default), and the longest a start may take (a PR's
	// fetch included)
	critIdle         = 15 * time.Minute
	critStartTimeout = 60 * time.Second
	// crit's first line on stderr: the daemon it started or restarted (with its pid) or joined, where it listens, and its
	// session; a whole line, never one inside another (a path or a branch crit quotes in a warning)
	critStartRe = regexp.MustCompile(`(?m)^(Started|Restarted|Connected to) crit daemon at https?://[^\s/]+:(\d+) \(session ([0-9A-Za-z_-]+)(?:, PID (\d+))?\)$`)
	// crit --version's first line: its major and minor
	critVersionRe = regexp.MustCompile(`^crit v?(\d+)\.(\d+)\.`)
)

// Review is one running review.
type Review struct {
	Job
	ID          string
	secret, key string
	ready       chan struct{} // closed once it listens (port) or failed to (err)
	err         error
	session     string   // crit's session, its comments' (crit comments --session) and its next round's
	policy      string   // its page's CSP, with the inline scripts of crit's page as it started (critPagePolicy)
	args        []string // its first client's, which a daemon gone (a crash) is started again with
	// where its daemon listens, and the daemon's pid (0: one it joined), as its crit last said: crit started again (a
	// crash) moves them (daemon, live)
	dmu       sync.Mutex
	port      int
	daemonPid int
	// done once stopped (Stop, idle, its own stop): no Finish Review to hand over, no next round
	ctx    context.Context
	cancel context.CancelFunc
	client atomic.Pointer[os.Process] // the round's crit client, while it runs
	busy   atomic.Int32               // requests in flight
	last   atomic.Int64               // when the last one ended (ms)
	proxy  *httputil.ReverseProxy
	done   chan struct{} // closed once the review has ended
	moveMu sync.Mutex    // one moveReview at a time
	// its PR branch's latest commit as last looked up, and when, and the commit crit last read (served): its page's bar
	headMu       sync.Mutex
	head, served string
	headAt       time.Time
	// one-time codes for a tab (code → until, ms)
	codesMu sync.Mutex
	codes   map[string]int64
}

// keptRound is a finished round's message no one could take: for the app to show (and copy) until dismissed.
type keptRound struct {
	ID     string `json:"id"`
	PaneID string `json:"paneId"`
	Desk   string `json:"desk"`
	URL    string `json:"url"`
	Text   string `json:"text"`
}

// Reviews is the bridge's running reviews.
type Reviews struct {
	Bin          string        // crit's path ("": not installed)
	idle         time.Duration // critIdle (tests shorten it)
	StartTimeout time.Duration // critStartTimeout (tests shorten it)
	settle       time.Duration // how long a review worktree's comments hold still before a moveReview (tests shorten it)
	look         time.Duration // how often a review worktree's page has its branch's latest commit looked up (tests shorten it)
	mu           sync.Mutex
	byID         map[string]*Review
	byKey        map[string]*Review // by what it reviews (dir, args)
	// review worktrees in use (dir), from a start until removed: one ending isn't taken by a new review of its PR meanwhile
	wtBusy map[string]bool
	// the lock reason of the review worktrees this bridge makes (its state dir's): one of another bridge, or the user's, is
	// never taken nor removed
	owner       string
	undelivered []keptRound
	file        string // where undelivered is kept ("": nowhere)
	// a finished round's message to whom it is for (false: no one took it; with turn, back once that agent's turn on it
	// has ended), and a change to what the State says
	Deliver  func(ctx context.Context, j Job, text string, turn bool) bool
	OnChange func()
}

// New is the reviews of a bridge whose state dir is stateDir ("": none kept), with what no one took there read back.
func New(stateDir string) *Reviews {
	bin, _ := exec.LookPath("crit")
	c := &Reviews{Bin: bin, idle: critIdle, StartTimeout: critStartTimeout, settle: time.Second, look: time.Minute, byID: map[string]*Review{}, byKey: map[string]*Review{}, OnChange: func() {}}
	sum := sha256.Sum256([]byte(stateDir))
	c.wtBusy, c.owner = map[string]bool{}, "yoicks review "+hex.EncodeToString(sum[:6])
	if stateDir != "" {
		c.file = filepath.Join(stateDir, "crit-undelivered.json")
		if b, err := os.ReadFile(c.file); err == nil {
			json.Unmarshal(b, &c.undelivered)
		}
	}
	return c
}

// saveUndelivered writes what no one took; c.mu held.
func (c *Reviews) saveUndelivered() {
	if c.file == "" {
		return
	}
	b, _ := json.Marshal(c.undelivered)
	if err := fsx.WritePrivate(c.file, b); err != nil {
		critLogf("could not save the reviews no one took: %s", err)
	}
}

// Views is every review the State shows: those running (open), then those no one took. With the Desks configured (desks),
// one of no Desk of them (an agent no Desk's account has, a Desk since taken out) is the first one's, so it shows somewhere.
func (c *Reviews) Views(desks ...string) []model.CritReviewView {
	c.mu.Lock()
	defer c.mu.Unlock()
	out := []model.CritReviewView{}
	opt := func(s string) *string {
		if s == "" {
			return nil
		}
		return &s
	}
	for _, rv := range c.byID {
		select {
		case <-rv.ready:
			if rv.err == nil {
				out = append(out, model.CritReviewView{ID: rv.ID, PaneID: opt(rv.PaneID), URL: opt(rv.URL), Desk: rv.Desk})
			}
		default:
		}
	}
	slices.SortFunc(out, func(a, b model.CritReviewView) int { return strings.Compare(a.ID, b.ID) })
	for _, u := range c.undelivered {
		out = append(out, model.CritReviewView{ID: u.ID, PaneID: opt(u.PaneID), URL: opt(u.URL), Desk: u.Desk, Undelivered: &u.Text})
	}
	for i := range out {
		if len(desks) > 0 && !slices.Contains(desks, out[i].Desk) {
			out[i].Desk = desks[0]
		}
	}
	return out
}

func randomHex(n int) string {
	b := make([]byte, n)
	rand.Read(b) // never fails (crypto/rand)
	return hex.EncodeToString(b)
}

// critEnv is the bridge's environment for crit: none of crit's own settings (where it listens, a share or public
// url), any free port (CRIT_PORT beats a checkout's .crit.config.json port: critOutput), sharing off, no update or
// integration check (no request out), and account's CLAUDE_CONFIG_DIR (an agent crit runs for a comment runs under it).
func critEnv(acct string) []string {
	var env []string
	for _, kv := range os.Environ() {
		if k, _, _ := strings.Cut(kv, "="); k != "CLAUDE_CONFIG_DIR" && !strings.HasPrefix(k, "CRIT_") {
			env = append(env, kv)
		}
	}
	env = append(env, "CRIT_HOST=127.0.0.1", "CRIT_PORT=0", "CRIT_PUBLIC_URL=", "CRIT_SHARE_URL=", "CRIT_NO_UPDATE_CHECK=1", "CRIT_NO_INTEGRATION_CHECK=1")
	for k, v := range account.Env(acct, "") {
		env = append(env, k+"="+v)
	}
	return env
}

// critOutput is where crit keeps its reviews for a user whose home is home: their own config's output, else crit's
// state folder. yoicks passes it as --output, as crit takes a reviewed checkout's .crit.config.json output over the
// user's own (and its port, hence CRIT_PORT in critEnv), with no trust asked: a PR would choose them. Before crit 0.25.0
// (xdg false: critXDG) that is ~/.crit.config.json and ~/.crit; from it on, each as crit's userdirs picks it: the XDG one
// ($XDG_CONFIG_HOME/crit/config.json, $XDG_STATE_HOME/crit; a variable unset, empty or relative: ~/.config,
// ~/.local/state) where it exists, else on a legacy install (~/.crit or ~/.crit.config.json there) the legacy one, else
// the XDG one: --output ~/.crit would make a fresh home a legacy install.
func critOutput(home string, xdg bool) string {
	exists := func(p string) bool { _, err := os.Stat(p); return err == nil }
	conf, state := filepath.Join(home, ".crit.config.json"), filepath.Join(home, ".crit")
	if xdg {
		legacy := exists(conf) || exists(state)
		pick := func(env, def, name, old string) string {
			dir := os.Getenv(env)
			if !filepath.IsAbs(dir) {
				dir = filepath.Join(home, def)
			}
			if p := filepath.Join(dir, "crit", name); exists(p) || !legacy {
				return p
			}
			return old
		}
		conf, state = pick("XDG_CONFIG_HOME", ".config", "config.json", conf), pick("XDG_STATE_HOME", filepath.Join(".local", "state"), "", state)
	}
	var own struct {
		Output string `json:"output"`
	}
	if b, err := os.ReadFile(conf); err == nil && json.Unmarshal(b, &own) == nil && own.Output != "" {
		return own.Output
	}
	return state
}

// critXDG is whether bin, the crit run, keeps its files in the XDG folders: crit 0.25.0 on, by its --version ("crit
// 0.25.1 (…)"), else (a `go install`'s "crit dev") by its module's version. One that says neither (a build from a
// checkout: "(devel)") is taken as older.
func critXDG(bin string) bool {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	out, _ := exec.CommandContext(ctx, bin, "--version").Output()
	m := critVersionRe.FindSubmatch(out)
	if m == nil {
		bi, err := buildinfo.ReadFile(bin)
		if err != nil {
			return false
		}
		if m = critVersionRe.FindSubmatch([]byte("crit " + bi.Main.Version)); m == nil {
			return false
		}
	}
	major, _ := strconv.Atoi(string(m[1]))
	minor, _ := strconv.Atoi(string(m[2]))
	return major > 0 || minor >= 25
}

// critStderr watches crit's stderr for its first line (where it listens) and keeps the end of it (why it failed).
type critStderr struct {
	mu    sync.Mutex
	buf   []byte
	found chan []string // critStartRe's match, once (sent)
	sent  bool
}

func (e *critStderr) Write(p []byte) (int, error) {
	e.mu.Lock()
	defer e.mu.Unlock()
	e.buf = append(e.buf, p...)
	if !e.sent {
		if m := critStartRe.FindSubmatch(e.buf); m != nil {
			e.found <- []string{string(m[1]), string(m[2]), string(m[3]), string(m[4])}
			e.sent = true
		}
	}
	if over := len(e.buf) - 4096; over > 0 { // matched first: a start line cut in two is at the end, kept
		e.buf = e.buf[over:]
	}
	return len(p), nil
}

// lastLine is the last line crit wrote (its error).
func (e *critStderr) lastLine() string {
	e.mu.Lock()
	defer e.mu.Unlock()
	lines := strings.Split(strings.TrimSpace(strings.ToValidUTF8(string(e.buf), "")), "\n")
	return strings.TrimSpace(lines[len(lines)-1])
}

// approved is whether crit said the review was approved (its stderr's `approved: true` at Finish Review).
func (e *critStderr) approved() bool {
	e.mu.Lock()
	defer e.mu.Unlock()
	return bytes.Contains(e.buf, []byte("approved: true"))
}

// ErrBusy: the checkout is in review already, for another agent or to-do item.
var ErrBusy = errors.New("this checkout is in review already, for another agent or to-do item: stop that review first (its menu's Stop review)")

// Open is the review of j's dir with its args: the one running, else a new one, once it listens. One running there for
// another agent or item is ErrBusy, with that review.
func (c *Reviews) Open(ctx context.Context, j Job) (*Review, error) {
	key := j.Dir + "\x00" + strings.Join(j.Args, "\x00")
	c.mu.Lock()
	rv := c.byKey[key]
	if rv != nil && (rv.PaneID != j.PaneID || rv.Desk != j.Desk || rv.URL != j.URL) {
		// one review per checkout (a second crit there would only join it): another agent's or item's is not this one's,
		// whose comments would go to the other
		c.mu.Unlock()
		return rv, ErrBusy
	}
	starting := rv == nil
	if starting {
		rv = &Review{Job: j, ID: randomHex(8), secret: randomHex(16), key: key, ready: make(chan struct{}), done: make(chan struct{}),
			codes: map[string]int64{}}
		rv.ctx, rv.cancel = context.WithCancel(context.Background())
		c.byKey[key], c.byID[rv.ID] = rv, rv
	}
	c.mu.Unlock()
	if starting {
		c.start(rv)
	}
	select {
	case <-rv.ready:
		return rv, rv.err
	case <-ctx.Done():
		return nil, ctx.Err()
	}
}

// Started is whether rv has started (a start in flight is its own requester's to see through).
func (rv *Review) Started() bool {
	select {
	case <-rv.ready:
		return rv.err == nil
	default:
		return false
	}
}

// GiveWay stops rv, holding a checkout for an agent or to-do item gone (no menu left to stop it from), for a new review.
func (rv *Review) GiveWay() {
	critLogf("review %s: its agent or to-do item is gone; stopping it for a new one", rv.ID)
	rv.Stop()
	select {
	case <-rv.done:
	case <-time.After(3 * time.Second):
	}
}

// running is the review of a Desk's PR that runs (or starts), wherever it was started; nil: none.
func (c *Reviews) running(desk, url string) *Review {
	c.mu.Lock()
	defer c.mu.Unlock()
	for _, rv := range c.byID {
		if rv.PaneID == "" && rv.Desk == desk && rv.URL == url {
			return rv
		}
	}
	return nil
}

// client is a round's `crit` client for rv, with args and the user's own --output (critOutput): it waits for Finish
// Review.
func (c *Reviews) client(rv *Review, args ...string) (*exec.Cmd, *critStderr) {
	stderr := &critStderr{found: make(chan []string, 1)}
	home, _ := os.UserHomeDir()
	cmd := exec.Command(c.Bin, append(slices.Clip(args), "--output", critOutput(home, critXDG(c.Bin)))...)
	cmd.Dir, cmd.Env = rv.Dir, critEnv(rv.Account)
	// its Finish Review prompt (a template a user may have changed): the comments are read as JSON instead (finished)
	cmd.Stdout = io.Discard
	cmd.Stderr = stderr
	cmd.WaitDelay = time.Second
	// ponytail: Pdeathsig is SIGKILL, so a bridge that dies leaves a daemon crit started (in its own session) running on
	// loopback until `crit stop`; a stop or restart of the bridge goes through StopAll
	cmd.SysProcAttr = model.ChildSysProcAttr()
	return cmd, stderr
}

// start runs crit for rv and closes rv.ready once it listens, or failed to; then its rounds, until it has ended.
func (c *Reviews) start(rv *Review) {
	fail := func(err error) {
		rv.err = err
		c.mu.Lock()
		delete(c.byKey, rv.key)
		delete(c.byID, rv.ID)
		c.mu.Unlock()
		close(rv.ready)
	}
	base := rv.Base
	if rv.WtRepo != "" { // a PR's worktree of the bridge's: made, or moved, to its branch's latest commit first
		c.mu.Lock()
		busy := c.wtBusy[rv.Dir]
		c.wtBusy[rv.Dir] = true
		c.mu.Unlock()
		var err error
		if busy {
			err = errors.New("the last review of this PR is still ending: open it again in a moment")
		} else if base, err = reviewWorktree(rv.ctx, rv.Job, c.owner); err != nil {
			c.mu.Lock()
			delete(c.wtBusy, rv.Dir)
			c.mu.Unlock()
		}
		if err != nil {
			close(rv.done)
			fail(err)
			return
		}
	}
	args := rv.Args // its first client's, and a start again's (rv.args)
	if base != "" {
		args = append(slices.Clip(args), "--base-branch", base)
	}
	rv.args = args
	cmd, stderr := c.client(rv, args...)
	started := make(chan error, 1)
	exited := make(chan struct{})
	go func() {
		// Pdeathsig fires when the thread that started a client ends: each round's starts on this one, kept until they have
		runtime.LockOSThread()
		defer runtime.UnlockOSThread()
		if err := cmd.Start(); err != nil {
			started <- err
			return
		}
		rv.client.Store(cmd.Process)
		started <- nil
		cmd.Wait()
		rv.client.Store(nil)
		close(exited)
		<-rv.ready // what start found (the port, the daemon it started) is set before a round's end reads it
		restarts := 0
		for round, out := cmd, stderr; ; {
			// its daemon gone (a crash: mid-round, crit's client ends with 1; or during the agent's turn) has crit started
			// again as the review first was (rv.args): crit's own restart of the session (its next_command's) drops
			// --output, and a checkout's .crit.config.json would choose where it keeps the review (critOutput)
			again := rv.crashed(round)
			if !again {
				if !c.nextRound(rv, round, out) {
					break
				}
				_, up := rv.live()
				again = !up
			}
			args := []string{"--session", rv.session, "--no-open"} // crit's next_command
			if again {
				// ponytail: critRestarts in all, then it ends: a crit that crashes at each start isn't started forever
				if restarts++; restarts > critRestarts {
					critLogf("review %s: its crit stopped again: %s", rv.ID, out.lastLine())
					break
				}
				critLogf("review %s: its crit stopped (%s): starting it again", rv.ID, out.lastLine())
				args = rv.args
			}
			c.moveReview(rv) // a review worktree: on its branch's latest, which the round re-reads and moves the comments onto
			rv.noteServed()  // what the round reads
			round, out = c.client(rv, args...)
			if err := round.Start(); err != nil {
				critLogf("review %s: its next round could not start: %s", rv.ID, err)
				break
			}
			rv.client.Store(round.Process)
			if rv.ctx.Err() != nil { // stopped as it started
				syscall.Kill(-round.Process.Pid, syscall.SIGTERM)
			}
			critLogf("review %s: next round", rv.ID)
			waited := make(chan struct{})
			go func() { round.Wait(); close(waited) }()
			ok := rv.follow(out, waited)
			if !ok {
				syscall.Kill(-round.Process.Pid, syscall.SIGTERM)
			}
			<-waited
			rv.client.Store(nil)
			if !ok {
				break
			}
		}
		c.ended(rv)
	}()
	if err := <-started; err != nil {
		c.releaseWorktree(rv)
		close(rv.done)
		fail(fmt.Errorf("crit could not start: %w", err))
		return
	}
	deadline := time.After(c.StartTimeout)
	where := func(m []string) {
		rv.port, _ = strconv.Atoi(m[1])
		rv.session = m[2]
		if m[3] != "" { // a daemon it started (its pid), not one it joined
			rv.daemonPid, _ = strconv.Atoi(m[3])
		}
	}
	select {
	case m := <-stderr.found:
		where(m)
	case <-exited:
		select { // it may have said where before it ended: the daemon it started is then stopped (ended)
		case m := <-stderr.found:
			where(m)
		default:
		}
		fail(fmt.Errorf("crit ended: %s", stderr.lastLine()))
		return
	case <-deadline:
		syscall.Kill(-cmd.Process.Pid, syscall.SIGTERM)
		fail(fmt.Errorf("crit didn't start within %s", c.StartTimeout))
		return
	}
	target := "http://127.0.0.1:" + strconv.Itoa(rv.port)
	// ready once its review is (a PR's is fetched first): crit's /api/session answers 503 until then. A crit that ends
	// meanwhile (a PR it couldn't fetch) is its error, not a page that is gone as it opens.
	probe := &http.Client{Timeout: 5 * time.Second}
	for ready := false; !ready; {
		select {
		case <-exited:
			fail(fmt.Errorf("crit ended: %s", stderr.lastLine()))
			return
		case <-deadline:
			syscall.Kill(-cmd.Process.Pid, syscall.SIGTERM)
			fail(fmt.Errorf("crit didn't start within %s", c.StartTimeout))
			return
		case <-time.After(100 * time.Millisecond):
			if resp, err := probe.Get(target + "/api/session"); err == nil {
				resp.Body.Close()
				ready = resp.StatusCode == http.StatusOK
			}
		}
	}
	// the scripts its page starts with, by hash: those alone run there, whatever answers on its port later
	policy, err := pagePolicy(probe, target)
	if err != nil {
		syscall.Kill(-cmd.Process.Pid, syscall.SIGTERM)
		fail(fmt.Errorf("crit's page couldn't be read: %w", err))
		return
	}
	rv.policy, rv.proxy = policy, rv.newProxy()
	rv.last.Store(model.NowMs())
	close(rv.ready)
	port, pid := rv.daemon()
	daemon := "joined a daemon running there"
	if pid != 0 {
		daemon = "daemon pid " + strconv.Itoa(pid)
	}
	critLogf("review %s started in %s: session %s, port %d, %s", rv.ID, rv.Dir, rv.session, port, daemon)
	rv.noteServed()
	c.OnChange()
	go c.watchIdle(rv)
	if rv.WtRepo != "" && pid != 0 { // not a daemon it joined: another's review
		go c.followComments(rv)
	}
}

// watchIdle stops rv once no request has been in flight for c.idle.
func (c *Reviews) watchIdle(rv *Review) {
	t := time.NewTicker(c.idle / 4)
	defer t.Stop()
	for {
		select {
		case <-rv.done:
			return
		case <-t.C:
			if rv.busy.Load() == 0 && time.Duration(model.NowMs()-rv.last.Load())*time.Millisecond >= c.idle {
				critLogf("review %s idle: stopping it", rv.ID)
				rv.Stop()
				return
			}
		}
	}
}

// Stop ends rv: its round's client (SIGTERM: one that started the daemon stops it), killed if it is still there 2 s
// on, and the wait for an agent's turn between two rounds; ended stops the daemon. Nothing is handed over: the user
// didn't finish it (what was written stays in crit's review, for its next opening).
func (rv *Review) Stop() {
	rv.cancel()
	p := rv.client.Load()
	if p == nil {
		return
	}
	syscall.Kill(-p.Pid, syscall.SIGTERM)
	go func() {
		select {
		case <-rv.done:
		case <-time.After(2 * time.Second):
			syscall.Kill(-p.Pid, syscall.SIGKILL)
		}
	}()
}

// nextRound is, once a round's client has ended, whether the review goes on: Finish Review with comments left open
// (crit's client ends with 0, its daemon stays, waiting for the agent), whose message went to whom it is for, back
// once that agent's turn on it has ended; or no one took it (kept for the app). An Approve's message goes too, and ends it.
func (c *Reviews) nextRound(rv *Review, cmd *exec.Cmd, stderr *critStderr) bool {
	// a failed start, a joined daemon's review (its own crit gets it), a stop, a crash
	if port, pid := rv.daemon(); rv.err != nil || pid == 0 || port == 0 || rv.ctx.Err() != nil || !cmd.ProcessState.Success() {
		return false
	}
	if stderr.approved() { // crit's client stops its daemon itself
		c.handOver(rv, critApproved(rv.Job, pushBranch(rv.Job)), false)
		return false
	}
	// its daemon stopped before Finish Review (`crit stop`): crit's client ends with 0 then
	if !daemonUp(rv) {
		return false
	}
	c.handOver(rv, c.finished(rv), true)
	return rv.ctx.Err() == nil
}

// critRestarts is how many times a review's crit is restarted after its client ended mid-round.
const critRestarts = 3

// crashed is whether round's client ended mid-round (crit 0.23.2's ends with 1 once its daemon is gone), the review
// neither stopped nor failed to start: crit is started again. One it joined isn't its to start.
func (rv *Review) crashed(round *exec.Cmd) bool {
	_, pid := rv.daemon()
	return rv.err == nil && pid != 0 && rv.ctx.Err() == nil && !round.ProcessState.Success()
}

// follow is whether the review goes on with a round's client, once it said where its daemon is (out): one it started
// (its own gone, a crash: on a port and pid of its own) is where the page goes from now on, the one it had changes
// nothing. False: it ended first, is another session, joined a daemon elsewhere, or had crit restart the session itself (a daemon gone since
// the look: crit's restart drops --output, critOutput).
func (rv *Review) follow(out *critStderr, ended <-chan struct{}) bool {
	var m []string
	select {
	case m = <-out.found:
	case <-ended:
		select { // it may have said where before it ended
		case m = <-out.found:
		default:
		}
	}
	if m == nil {
		critLogf("review %s: its next round ended before it started: %s", rv.ID, out.lastLine())
		return false
	}
	port, _ := strconv.Atoi(m[1])
	pid, _ := strconv.Atoi(m[3])
	was, _ := rv.daemon()
	switch {
	case m[0] == "Restarted":
		critLogf("review %s: crit restarted its daemon itself, without the review's settings", rv.ID)
		return false
	case m[2] != rv.session: // not the review crit keeps the comments of
		critLogf("review %s: its next round is another session, %s", rv.ID, m[2])
		return false
	case pid == 0 && port != was:
		critLogf("review %s: its next round joined another daemon, on port %d", rv.ID, port)
		return false
	case pid != 0:
		rv.dmu.Lock()
		rv.port, rv.daemonPid = port, pid
		rv.dmu.Unlock()
		critLogf("review %s: its crit started again: port %d, daemon pid %d", rv.ID, port, pid)
	}
	return true
}

// daemon is where rv's daemon listens, and its pid (0: one it joined).
func (rv *Review) daemon() (port, pid int) {
	rv.dmu.Lock()
	defer rv.dmu.Unlock()
	return rv.port, rv.daemonPid
}

// live is where rv's daemon listens, while it runs: its own while its pid lives (once it is gone, whatever answers on its
// port isn't its crit, until it is started again), one it joined while the review does.
func (rv *Review) live() (int, bool) {
	port, pid := rv.daemon()
	// ponytail: a pid that lives, not the port's listener: a daemon gone but not yet reaped (its client ends a moment
	// later, then init reaps it) passes for that moment; the listener's uid (/proc/net/tcp, Linux only) would close it
	return port, port != 0 && (pid == 0 || syscall.Kill(pid, 0) == nil)
}

// daemonUp is whether rv's daemon still answers.
func daemonUp(rv *Review) bool {
	port, _ := rv.daemon()
	probe := &http.Client{Timeout: 2 * time.Second}
	resp, err := probe.Get(fmt.Sprintf("http://127.0.0.1:%d/api/session", port))
	if err != nil {
		return false
	}
	resp.Body.Close()
	return true
}

// ended is rv over (an Approve, a stop, a crash): the daemon its clients started is stopped, and rv forgotten.
func (c *Reviews) ended(rv *Review) {
	rv.cancel()
	c.mu.Lock()
	if c.byID[rv.ID] == rv {
		delete(c.byKey, rv.key)
		delete(c.byID, rv.ID)
	}
	c.mu.Unlock()
	port, pid := rv.daemon()
	if pid != 0 && port != 0 {
		// as `crit stop` asks it: no Origin, and the pid it must be (a port since taken by another is left alone)
		cl := &http.Client{Timeout: 2 * time.Second}
		if resp, err := cl.Post(fmt.Sprintf("http://127.0.0.1:%d/api/shutdown?pid=%d", port, pid), "application/json", nil); err == nil {
			resp.Body.Close()
		}
	}
	rv.moveMu.Lock() // a move on its way ends first
	c.releaseWorktree(rv)
	rv.moveMu.Unlock()
	close(rv.done)
	if port != 0 {
		critLogf("review %s ended", rv.ID)
	}
	c.OnChange()
}

// finished is the message of rv's Finish Review: its open comments (`crit comments --json`: crit's handoff for an agent,
// without its instructions, which have the agent run the next round itself), each where it is.
func (c *Reviews) finished(rv *Review) string {
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, c.Bin, "comments", "--json", "--session", rv.session)
	cmd.Dir, cmd.Env = rv.Dir, critEnv(rv.Account)
	out := &model.CappedBuffer{Max: 4 << 20}
	cmd.Stdout = out
	var comments []critComment
	if err := cmd.Run(); err != nil || json.Unmarshal([]byte(out.String()), &comments) != nil {
		// the review is crit's still (its review file): say there is one
		return critHead(rv.Of) + ": its comments couldn't be read here; `crit comments --session " + rv.session + "` has them."
	}
	return critMessage(rv.Of, rv.session, critNext(rv.Job, pushBranch(rv.Job)), comments)
}

// handOver gives a finished round's message to whom it is for (with turn: back once that agent's turn on it has ended),
// else keeps it for the app.
func (c *Reviews) handOver(rv *Review, text string, turn bool) {
	if c.Deliver != nil && c.Deliver(rv.ctx, rv.Job, text, turn) {
		critLogf("review %s: its comments were sent", rv.ID)
		return
	}
	if rv.ctx.Err() != nil { // stopped meanwhile: nothing to keep
		return
	}
	critLogf("review %s: no one could take its comments; the app shows them", rv.ID)
	c.mu.Lock()
	// an id of its own: the review goes on (its Stop isn't this one's Dismiss)
	c.undelivered = append(c.undelivered, keptRound{ID: randomHex(8), PaneID: rv.PaneID, Desk: rv.Desk, URL: rv.URL, Text: text})
	c.saveUndelivered()
	c.mu.Unlock()
	c.OnChange()
}

// Dismiss ends the review id: Stop on one running, Dismiss on one no one took; false when there is none.
func (c *Reviews) Dismiss(id string) bool {
	c.mu.Lock()
	rv := c.byID[id]
	i := slices.IndexFunc(c.undelivered, func(u keptRound) bool { return u.ID == id })
	if i >= 0 {
		c.undelivered = slices.Delete(c.undelivered, i, i+1)
		c.saveUndelivered()
	}
	c.mu.Unlock()
	if rv != nil {
		rv.Stop()
	}
	if i >= 0 {
		c.OnChange()
	}
	return rv != nil || i >= 0
}

// StopAll stops every review; the wait (≤ 2.5 s) is the func it returns.
func (c *Reviews) StopAll() (wait func()) {
	c.mu.Lock()
	var all []*Review
	for _, rv := range c.byID {
		all = append(all, rv)
	}
	c.mu.Unlock()
	for _, rv := range all {
		rv.Stop()
	}
	return func() {
		end := time.After(2500 * time.Millisecond)
		for _, rv := range all {
			select {
			case <-rv.done:
			case <-end:
				return
			}
		}
	}
}
