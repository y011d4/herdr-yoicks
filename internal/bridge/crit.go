package bridge

// A diff review in crit (github.com/tomasz-tomczyk/crit), when it is on PATH. `POST /api/crit` starts `crit
// --no-open` in an agent's checkout ({paneId}: its uncommitted changes and its branch against its base), or, for a Desk's
// to-do PR ({desk, url}), the same in a checkout on the PR's branch (its worker's: each round shows what was changed
// there, as crit's next round reads a checkout again) or else the same in a worktree of the bridge's own next to its repo,
// detached at the branch's latest commit and moved there again before each round and as comments change (a worker's
// replies): crit re-reads it and moves the comments by its diff, which `crit --pr` never does (it keeps the head it
// fetched at its start). It gives back the one running for the same, and
// its page is served under /crit/<id>/ (critProxy). The app opens it in a tab of its own; the State's `critReviews`
// says which run (an agent's row and a to-do item show it, with Open and Stop: `DELETE /api/crit/<id>`).
//
// crit is a page on 127.0.0.1 with no auth of its own: it checks that the Host is a loopback one (the proxy sends
// its own) and that a browser's write is same-origin (it is: the app's). Its page fetches /api/… from the root: a
// script put first in its <head> (critShim) prefixes those with /crit/<id>. A tab can't carry the bearer token, and
// one an installed app opens may be in a browser with another cookie jar: so the POST, which needs the token, answers
// a one-time code (`open`: /crit/<id>/?code=…, two minutes), which the tab's first request trades for a cookie for that
// path alone (HttpOnly, SameSite=Lax: a tab opened from another app is a cross-site navigation), the code then gone
// from its address. A review runs under the account of whom it is for (the pane's, the Desk's), refused in a dir whose
// direnv says another, as `agent start` is.
//
// It goes in rounds, as crit's own loop with an agent does (its /crit skill): a `crit` client waits for Finish Review
// and ends there; with comments left open crit's daemon stays, its page "waiting for your agent", and the comments
// (`crit comments --json`, crit's handoff for agents) go as a message to whom the review is for (deliverReview): the
// agent its review was started on; for a PR, the worker its to-do item names, else its Desk. The message says to answer
// each in crit (`crit comment --session <its session> --reply-to <id>`, which reaches the daemon from any dir), the
// fixes on a branch its Approve pushes committed first, unpushed till then (critNext), and once
// that agent's turn on it has ended the bridge runs the next round's client (`crit --session <it>`, crit's next_command):
// the page shows the new round, the threads carried forward with their replies. One no one could take stays for the
// app (`undelivered`, to copy; kept in <state>/crit-undelivered.json until dismissed) and the next round starts at once.
// It ends at an Approve (no comment open: crit's client stops its daemon itself; its message is the go-ahead to push the
// checkout's branch, when it has one of its own: critApproved), at Stop, once left alone for critIdle
// (no request in flight, so an open page, whose event stream is one, keeps it), or with the bridge: the bridge stops
// the daemon its first client started (its /api/shutdown?pid=, as `crit stop` does). One that joined a daemon already
// running (the agent's own `crit`) never stops it, nor hands its review over (that crit gets it). Never shared:
// CRIT_SHARE_URL is empty (crit's off switch), the proxy refuses /api/share* and /api/auth/*, the message says never
// to `crit share` or `crit push`, and the bridge pushes nothing to GitHub (an agent told to at an Approve does, itself).

import (
	"bufio"
	"bytes"
	"cmp"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httputil"
	"net/url"
	"os"
	"os/exec"
	"path"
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
)

const critCookie = "yoicks_crit"

var (
	// how long a review no page looks at lives on (critReviews.idle's default), and the longest a start may take (a
	// PR's fetch included)
	critIdle         = 15 * time.Minute
	critStartTimeout = 60 * time.Second
	// how long a tab has to trade its code for the cookie
	critCodeTTL = 2 * time.Minute
	// crit's first line on stderr: the daemon it started (with its pid) or joined, where it listens, and its session
	critStartRe = regexp.MustCompile(`(Started|Connected to) crit daemon at https?://[^\s/]+:(\d+) \(session ([0-9A-Za-z_-]+)(?:, PID (\d+))?\)`)
	// a remote's owner/repo, whatever its host (an ssh alias of github.com too)
	remoteRepoRe = regexp.MustCompile(`[:/]([^/:]+)/([^/]+?)(?:\.git)?/?$`)
)

// critShim, first in crit's <head>: its fetch, XHR and event stream urls from the root go under /crit/<id>.
const critShim = `<script>(function(){var P=location.pathname.match(/^\/crit\/[^\/]+/)[0];` +
	`function f(u){return typeof u==="string"&&u[0]==="/"&&u[1]!=="/"&&u.indexOf(P+"/")!==0?P+u:u}` +
	`var F=window.fetch;window.fetch=function(i,o){return F.call(this,f(i),o)};` +
	`var X=XMLHttpRequest.prototype.open;XMLHttpRequest.prototype.open=function(m,u){arguments[1]=f(u);return X.apply(this,arguments)};` +
	`var E=window.EventSource;window.EventSource=function(u,c){return new E(f(u),c)};window.EventSource.prototype=E.prototype})()</script>`

// critHeadBar, after critShim in crit's <head>: for a PR's review in a worktree of the bridge's, a small bar at the page's
// bottom left with the commit the page shows (crit's names the branch, never its commit) and, once the PR's branch has a
// later one, that it is older, with a button that moves the worktree there (moveReview) and reloads the page, as crit
// redraws a page's code only at a round or a load. It reads /crit/<id>/.yoicks/head (critProxy's, heads) every 10 s.
const critHeadBar = `<script>(function(){var P=location.pathname.match(/^\/crit\/[^\/]+/)[0],b;` +
	`function show(h){if(!h||!h.shown){if(b){b.remove();b=null}return}` +
	`if(!b){b=document.createElement("div");b.setAttribute("data-yoicks-head","");b.style.cssText="position:fixed;left:8px;bottom:8px;` +
	`z-index:2147483647;display:flex;gap:8px;align-items:center;max-width:calc(100vw - 16px);font:12px/1.5 system-ui,sans-serif;` +
	`padding:4px 8px;border-radius:6px;color:#fff;box-shadow:0 1px 4px rgba(0,0,0,.3)";document.body.appendChild(b)}` +
	`var old=h.latest&&h.latest!==h.shown;b.style.background=old?"#b45309":"rgba(32,32,32,.9)";` +
	`b.textContent=old?"Older than the PR: showing "+h.shown.slice(0,7)+", the PR is at "+h.latest.slice(0,7):"PR at "+h.shown.slice(0,7);` +
	`if(old){var k=document.createElement("button");k.textContent="Show the latest";k.style.cssText="font:inherit;cursor:pointer;padding:0 6px;white-space:nowrap";` +
	`k.addEventListener("click",function(){k.disabled=true;fetch(P+"/.yoicks/refresh",{method:"POST"}).then(function(r){if(!r.ok)throw r;location.reload()})` +
	`.catch(function(){k.disabled=false})});b.appendChild(k)}}` +
	`function look(){fetch(P+"/.yoicks/head").then(function(r){return r.json()}).then(show,function(){})}` +
	`addEventListener("DOMContentLoaded",look);setInterval(look,10000)})()</script>`

// an inline script of crit's page (its attributes, its text), and a script tag's src
var (
	inlineScriptRe = regexp.MustCompile(`(?is)<script\b([^>]*)>(.*?)</script>`)
	srcAttrRe      = regexp.MustCompile(`(?i)\bsrc\s*=`)
)

// critPagePolicy is the CSP of crit's page, which runs in the app's origin, beside its token: only crit's own scripts
// run (its files, and the inline ones the page came with, by hash: no other inline script, handler or javascript: url),
// so what it shows of a repository or a PR can't run code there.
func critPagePolicy(page []byte) string {
	scripts := "'self' 'wasm-unsafe-eval'"
	for _, m := range inlineScriptRe.FindAllSubmatch(page, -1) {
		if !srcAttrRe.Match(m[1]) {
			sum := sha256.Sum256(m[2])
			scripts += " 'sha256-" + base64.StdEncoding.EncodeToString(sum[:]) + "'"
		}
	}
	return "default-src 'self'; script-src " + scripts + "; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; " +
		"font-src 'self' data: https://fonts.gstatic.com; img-src 'self' data: blob: https:; connect-src 'self'; " +
		"worker-src 'self' blob:; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'"
}

// critJob is what a review is of and for: crit's dir and args, the account it runs under, and whom its comments go to
// (the agent's pane; else, a PR's, the worker its to-do item names and its Desk). desk is also where the app shows a
// review no one could take.
type critJob struct {
	dir, account              string
	args                      []string
	paneID, desk, url, worker string
	of                        string // what the message says it reviewed
	// a stacked PR's base, for its branch's checkout: crit's --base-branch, not in what the review is keyed by (one per
	// checkout, as crit's daemon is, whatever it diffs against)
	base string
	// a PR's review in a worktree of the bridge's (reviewWorktree, dir): the checkout whose repository it is of, the PR's
	// number, and its branch ("": a fork's PR); base is then the PR's base branch, which its start makes a ref
	wtRepo, prNum, branch string
}

// critReview is one running review.
type critReview struct {
	critJob
	id, secret, key string
	ready           chan struct{} // closed once it listens (port) or failed to (err)
	err             error
	port, daemonPid int    // daemonPid: the daemon its first client started (0: it joined one)
	session         string // crit's session, its comments' (crit comments --session) and its next round's
	// done once stopped by the bridge (Stop, idle, its own stop): no Finish Review to hand over, no next round
	ctx    context.Context
	cancel context.CancelFunc
	client atomic.Pointer[os.Process] // the round's crit client, while it runs
	busy   atomic.Int32               // requests in flight
	last   atomic.Int64               // when the last one ended (ms)
	proxy  *httputil.ReverseProxy
	done   chan struct{} // closed once the review has ended
	// one moveReview at a time
	moveMu sync.Mutex
	// its PR branch's latest commit as last looked up, and when, and the commit crit last read (served): its page's bar
	headMu       sync.Mutex
	head, served string
	headAt       time.Time
	// one-time codes for a tab (code → until, ms)
	codesMu sync.Mutex
	codes   map[string]int64
}

// critUndelivered is a finished review no one could take: for the app to show (and copy) until dismissed.
type critUndelivered struct {
	ID     string `json:"id"`
	PaneID string `json:"paneId"`
	Desk   string `json:"desk"`
	URL    string `json:"url"`
	Text   string `json:"text"`
	// its Desk in a file a bridge from before Homes were Desks wrote: read as Desk
	Home string `json:"home,omitempty"`
}

// critReviews is the bridge's running reviews.
type critReviews struct {
	bin          string        // crit's path ("": not installed)
	idle         time.Duration // critIdle (tests shorten it)
	startTimeout time.Duration // critStartTimeout (tests shorten it)
	settle       time.Duration // how long a review worktree's comments hold still before a moveReview (tests shorten it)
	look         time.Duration // how often a review worktree's page has its branch's latest commit looked up (tests shorten it)
	mu           sync.Mutex
	byID         map[string]*critReview
	// by what it reviews (dir, args)
	byKey map[string]*critReview
	// review worktrees in use (dir), from a start until removed: one ending isn't taken by a new review of its PR meanwhile
	wtBusy map[string]bool
	// the lock reason of the review worktrees this bridge makes (its state dir's): one of another bridge, or the user's, is
	// never taken nor removed
	owner       string
	undelivered []critUndelivered
	file        string // where undelivered is kept ("": nowhere)
	// a finished round's message to whom it is for (false: no one took it; with turn, back once that agent's turn on it
	// has ended), and a change to what the State says
	deliver  func(ctx context.Context, rv *critReview, text string, turn bool) bool
	onChange func()
}

func newCritReviews(stateDir string) *critReviews {
	bin, _ := exec.LookPath("crit")
	c := &critReviews{bin: bin, idle: critIdle, startTimeout: critStartTimeout, settle: time.Second, look: time.Minute, byID: map[string]*critReview{}, byKey: map[string]*critReview{}, onChange: func() {}}
	sum := sha256.Sum256([]byte(stateDir))
	c.wtBusy, c.owner = map[string]bool{}, "yoicks review "+hex.EncodeToString(sum[:6])
	if stateDir != "" {
		c.file = filepath.Join(stateDir, "crit-undelivered.json")
		if b, err := os.ReadFile(c.file); err == nil {
			json.Unmarshal(b, &c.undelivered)
			for i, u := range c.undelivered {
				if u.Desk == "" {
					c.undelivered[i].Desk, c.undelivered[i].Home = u.Home, ""
				}
			}
		}
	}
	return c
}

// saveUndelivered writes what no one took; c.mu held.
func (c *critReviews) saveUndelivered() {
	if c.file == "" {
		return
	}
	b, _ := json.Marshal(c.undelivered)
	if err := writeFile0600(c.file, b); err != nil {
		critLogf("could not save the reviews no one took: %s", err)
	}
}

// CritReviewView is a review as the State has it: one running, or one finished that no one took.
type CritReviewView struct {
	ID string `json:"id"`
	// an agent's review: its pane; a PR's: its url (the other null)
	PaneID *string `json:"paneId"`
	URL    *string `json:"url"`
	// its Desk: the to-do list's for a PR, the Desk of the agent's account for an agent, else the first one (where the app
	// shows it when no one takes it)
	Desk string `json:"desk"`
	// its Finish Review's message, when no one could take it; null while it runs
	Undelivered *string `json:"undelivered"`
}

// defNames is the configured Desks' names, in order.
func defNames(defs []OrchestratorDef) []string {
	var names []string
	for _, d := range defs {
		names = append(names, d.Name)
	}
	return names
}

// views is every review the State shows: those running (open), then those no one took. With the Desks configured (desks),
// one of no Desk of them (an agent no Desk's account has, a Desk since taken out) is the first one's, so it shows somewhere.
func (c *critReviews) views(desks ...string) []CritReviewView {
	c.mu.Lock()
	defer c.mu.Unlock()
	out := []CritReviewView{}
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
				out = append(out, CritReviewView{ID: rv.id, PaneID: opt(rv.paneID), URL: opt(rv.url), Desk: rv.desk})
			}
		default:
		}
	}
	slices.SortFunc(out, func(a, b CritReviewView) int { return strings.Compare(a.ID, b.ID) })
	for _, u := range c.undelivered {
		out = append(out, CritReviewView{ID: u.ID, PaneID: opt(u.PaneID), URL: opt(u.URL), Desk: u.Desk, Undelivered: &u.Text})
	}
	for i := range out {
		if len(desks) > 0 && !slices.Contains(desks, out[i].Desk) {
			out[i].Desk = desks[0]
		}
	}
	return out
}

// code is a new one-time code that trades for rv's cookie (critProxy).
func (rv *critReview) code() string {
	rv.codesMu.Lock()
	defer rv.codesMu.Unlock()
	now := nowMs()
	for k, until := range rv.codes {
		if until < now {
			delete(rv.codes, k)
		}
	}
	code := randomHex(16)
	rv.codes[code] = now + critCodeTTL.Milliseconds()
	return code
}

// useCode is whether code is one of rv's, unused and in time; it is used up.
func (rv *critReview) useCode(code string) bool {
	rv.codesMu.Lock()
	defer rv.codesMu.Unlock()
	for k, until := range rv.codes {
		if subtle.ConstantTimeCompare([]byte(k), []byte(code)) == 1 {
			delete(rv.codes, k)
			return until >= nowMs()
		}
	}
	return false
}

func randomHex(n int) string {
	b := make([]byte, n)
	rand.Read(b) // never fails (crypto/rand)
	return hex.EncodeToString(b)
}

// critEnv is the bridge's environment for crit: none of crit's own settings (where it listens, a share or public
// url), sharing off, no update or integration check (no request out), and account's CLAUDE_CONFIG_DIR (an agent crit
// runs for a comment runs under it).
func critEnv(account string) []string {
	var env []string
	for _, kv := range os.Environ() {
		if k, _, _ := strings.Cut(kv, "="); k != "CLAUDE_CONFIG_DIR" && !strings.HasPrefix(k, "CRIT_") {
			env = append(env, kv)
		}
	}
	env = append(env, "CRIT_HOST=127.0.0.1", "CRIT_PUBLIC_URL=", "CRIT_SHARE_URL=", "CRIT_NO_UPDATE_CHECK=1", "CRIT_NO_INTEGRATION_CHECK=1")
	for k, v := range accountEnv(account, "") {
		env = append(env, k+"="+v)
	}
	return env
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

// open is the review of j's dir with its args: the one running, else a new one, once it listens.
func (c *critReviews) open(ctx context.Context, j critJob) (*critReview, error) {
	key := j.dir + "\x00" + strings.Join(j.args, "\x00")
	c.mu.Lock()
	rv := c.byKey[key]
	if rv != nil && (rv.paneID != j.paneID || rv.desk != j.desk || rv.url != j.url) {
		// one review per checkout (a second crit there would only join it): another agent's or item's is not this one's,
		// whose comments would go to the other
		c.mu.Unlock()
		return rv, errReviewBusy
	}
	starting := rv == nil
	if starting {
		rv = &critReview{critJob: j, id: randomHex(8), secret: randomHex(16), key: key, ready: make(chan struct{}), done: make(chan struct{}),
			codes: map[string]int64{}}
		rv.ctx, rv.cancel = context.WithCancel(context.Background())
		c.byKey[key], c.byID[rv.id] = rv, rv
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

// client is a round's `crit` client for rv, with args: it waits for Finish Review.
func (c *critReviews) client(rv *critReview, args ...string) (*exec.Cmd, *critStderr) {
	stderr := &critStderr{found: make(chan []string, 1)}
	cmd := exec.Command(c.bin, args...)
	cmd.Dir, cmd.Env = rv.dir, critEnv(rv.account)
	// its Finish Review prompt (a template a user may have changed): the comments are read as JSON instead (finished)
	cmd.Stdout = io.Discard
	cmd.Stderr = stderr
	cmd.WaitDelay = time.Second
	// ponytail: Pdeathsig is SIGKILL, so a bridge that dies leaves a daemon crit started (in its own session) running on
	// loopback until `crit stop`; a stop or restart of the bridge goes through stopAll
	cmd.SysProcAttr = childSysProcAttr()
	return cmd, stderr
}

// start runs crit for rv and closes rv.ready once it listens, or failed to; then its rounds, until it has ended.
func (c *critReviews) start(rv *critReview) {
	fail := func(err error) {
		rv.err = err
		c.mu.Lock()
		delete(c.byKey, rv.key)
		delete(c.byID, rv.id)
		c.mu.Unlock()
		close(rv.ready)
	}
	base := rv.base
	if rv.wtRepo != "" { // a PR's worktree of the bridge's: made, or moved, to its branch's latest commit first
		c.mu.Lock()
		busy := c.wtBusy[rv.dir]
		c.wtBusy[rv.dir] = true
		c.mu.Unlock()
		var err error
		if busy {
			err = errors.New("the last review of this PR is still ending: open it again in a moment")
		} else if base, err = reviewWorktree(rv.ctx, rv.critJob, c.owner); err != nil {
			c.mu.Lock()
			delete(c.wtBusy, rv.dir)
			c.mu.Unlock()
		}
		if err != nil {
			close(rv.done)
			fail(err)
			return
		}
	}
	args := rv.args
	if base != "" {
		args = append(slices.Clip(args), "--base-branch", base)
	}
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
		for round, out := cmd, stderr; c.nextRound(rv, round, out); {
			c.moveReview(rv) // a review worktree: on its branch's latest, which the round re-reads and moves the comments onto
			rv.noteServed()  // what the round reads
			// ponytail: a daemon gone since nextRound looked has this client start another, on a port the page doesn't
			// reach; idle then stops the review (its SIGTERM stops that daemon too)
			round, out = c.client(rv, "--session", rv.session, "--no-open")
			if err := round.Start(); err != nil {
				critLogf("review %s: its next round could not start: %s", rv.id, err)
				break
			}
			rv.client.Store(round.Process)
			if rv.ctx.Err() != nil { // stopped as it started
				syscall.Kill(-round.Process.Pid, syscall.SIGTERM)
			}
			critLogf("review %s: next round", rv.id)
			round.Wait()
			rv.client.Store(nil)
		}
		c.ended(rv)
	}()
	if err := <-started; err != nil {
		c.releaseWorktree(rv)
		close(rv.done)
		fail(fmt.Errorf("crit could not start: %w", err))
		return
	}
	deadline := time.After(c.startTimeout)
	where := func(m []string) {
		rv.port, _ = strconv.Atoi(m[1])
		rv.session = m[2]
		if m[0] == "Started" {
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
		fail(fmt.Errorf("crit didn't start within %s", c.startTimeout))
		return
	}
	target := &url.URL{Scheme: "http", Host: "127.0.0.1:" + strconv.Itoa(rv.port)}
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
			fail(fmt.Errorf("crit didn't start within %s", c.startTimeout))
			return
		case <-time.After(100 * time.Millisecond):
			if resp, err := probe.Get(target.String() + "/api/session"); err == nil {
				resp.Body.Close()
				ready = resp.StatusCode == http.StatusOK
			}
		}
	}
	prefix := "/crit/" + rv.id
	rv.proxy = &httputil.ReverseProxy{
		Rewrite: func(r *httputil.ProxyRequest) {
			r.SetURL(target)
			r.Out.URL.Path = strings.TrimPrefix(r.In.URL.Path, prefix)
			r.Out.URL.RawPath = strings.TrimPrefix(r.In.URL.RawPath, prefix)
			r.Out.Host = target.Host // crit's DNS-rebinding check wants a loopback Host
			r.Out.Header.Del("Authorization")
			r.Out.Header.Del("Cookie") // ours is the bridge's; crit has none
			if r.Out.URL.Path == "/" {
				r.Out.Header.Del("Accept-Encoding") // its page, which gets the shim, as plain text
			}
		},
		ModifyResponse: func(resp *http.Response) error {
			resp.Header.Set("X-Content-Type-Options", "nosniff")
			typ := resp.Header.Get("Content-Type")
			// any of the types a browser runs as a script (javascript, ecmascript, jscript, livescript…)
			script := func() bool { return strings.Contains(strings.ToLower(typ), "script") }
			if p := resp.Request.URL.Path; p != "/" {
				// what crit serves of a repository (its files, under /files/; a file's or an attachment's content) is never
				// a script of this origin, which the page's 'self' would let run (nor typeless: nosniff lets that one run)
				if (strings.HasPrefix(p, "/files/") || strings.HasPrefix(p, "/api/") || strings.HasPrefix(p, "/preview-content")) &&
					(typ == "" || script()) {
					typ = "text/plain; charset=utf-8"
					resp.Header.Set("Content-Type", typ)
				}
				// and anything opened as a page but crit's own gets an origin of its own and no script (a script, crit's
				// worker's, isn't a page)
				if !script() {
					resp.Header.Set("Content-Security-Policy", "sandbox")
				}
				return nil
			}
			if resp.Header.Get("Content-Encoding") != "" || !strings.HasPrefix(typ, "text/html") {
				resp.Header.Set("Content-Security-Policy", "sandbox") // not crit's page as known: no script
				return nil
			}
			b, err := io.ReadAll(io.LimitReader(resp.Body, 16<<20))
			resp.Body.Close()
			if err != nil {
				return err
			}
			b = bytes.Replace(b, []byte("<head>"), []byte("<head>"+critShim+critHeadBar), 1)
			resp.Header.Set("Content-Security-Policy", critPagePolicy(b))
			resp.Body = io.NopCloser(bytes.NewReader(b))
			resp.ContentLength = int64(len(b))
			resp.Header.Set("Content-Length", strconv.Itoa(len(b)))
			return nil
		},
		FlushInterval: -1, // its event stream as it comes
		ErrorHandler: func(w http.ResponseWriter, _ *http.Request, _ error) {
			http.Error(w, "this review has ended", http.StatusBadGateway)
		},
	}
	rv.last.Store(nowMs())
	close(rv.ready)
	daemon := "joined a daemon running there"
	if rv.daemonPid != 0 {
		daemon = "daemon pid " + strconv.Itoa(rv.daemonPid)
	}
	critLogf("review %s started in %s: session %s, port %d, %s", rv.id, rv.dir, rv.session, rv.port, daemon)
	rv.noteServed()
	c.onChange()
	go c.watchIdle(rv)
	if rv.wtRepo != "" && rv.daemonPid != 0 { // not a daemon it joined: another's review
		go c.followComments(rv)
	}
}

// followComments moves a review worktree (moveReview) once a change to its review's comments has settled for c.settle:
// above all an agent's replies in crit, which come once its fixes are committed (critNext), so they show over the code
// they answer and not at the next round. crit's event stream says when (a reply from any dir is one, checked live on
// 0.23.2); it ends with the review.
func (c *critReviews) followComments(rv *critReview) {
	changed := make(chan struct{}, 1)
	go func() {
		req, _ := http.NewRequestWithContext(rv.ctx, http.MethodGet, fmt.Sprintf("http://127.0.0.1:%d/api/events", rv.port), nil)
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			return
		}
		defer resp.Body.Close()
		sc := bufio.NewScanner(resp.Body)
		sc.Buffer(nil, 16<<20) // an event's data can be long (a Finish's comments)
		for sc.Scan() {
			if sc.Text() == "event: comments-changed" {
				select {
				case changed <- struct{}{}:
				default:
				}
			}
		}
	}()
	for {
		select {
		case <-rv.ctx.Done():
			return
		case <-changed:
		}
		select { // several replies at once: one look
		case <-rv.ctx.Done():
			return
		case <-time.After(c.settle):
		}
		select {
		case <-changed:
		default:
		}
		c.moveReview(rv)
	}
}

// moveReview moves a review worktree of the bridge's to its PR branch's latest commit (reviewTip). crit re-reads a
// checkout at each round and as its page loads, and moves the comments with the change by its diff (checked live on
// 0.23.2: one on a line that moved follows it, one on a line rewritten in place too), which a `crit --pr` review never
// does; an open page shows it from its next round or reload (crit redraws a page's code only then). Nothing for a review
// of an agent's own checkout, nor once the review has ended; a checkout begun is never cut short (ended waits for it).
func (c *critReviews) moveReview(rv *critReview) {
	if rv.wtRepo == "" {
		return
	}
	rv.moveMu.Lock()
	defer rv.moveMu.Unlock()
	if rv.ctx.Err() != nil {
		return
	}
	tip, err := reviewTip(rv.ctx, rv.critJob)
	if err != nil {
		critLogf("review %s: its branch's latest commit can't be read: %s", rv.id, err)
		return
	}
	rv.noteHead(tip)
	head, err := gitIn(rv.ctx, rv.dir, "rev-parse", "HEAD")
	if err != nil || head == tip || rv.ctx.Err() != nil {
		return
	}
	if _, err := gitIn(context.Background(), rv.dir, "checkout", "--quiet", "--detach", tip); err != nil {
		critLogf("review %s: its worktree can't move to %s: %s", rv.id, tip, err)
		return
	}
	critLogf("review %s: now at %s (was %s)", rv.id, tip, head)
}

// noteHead keeps a review worktree's branch's latest commit as last looked up, for its page's bar.
func (rv *critReview) noteHead(tip string) {
	rv.headMu.Lock()
	rv.head, rv.headAt = tip, time.Now()
	rv.headMu.Unlock()
}

// noteServed keeps the commit a review worktree is at as the one crit reads now (its start, a round, its page loading),
// for its page's bar: what the page shows.
func (rv *critReview) noteServed() {
	if rv.wtRepo == "" {
		return
	}
	head, _ := gitIn(rv.ctx, rv.dir, "rev-parse", "HEAD")
	rv.headMu.Lock()
	rv.served = head
	rv.headMu.Unlock()
}

// heads is the commit a review worktree's page shows (the one crit last read, noteServed) and its branch's latest
// (reviewTip), looked up again once c.look old: its page's bar, critHeadBar. Both "" for a review of an agent's own
// checkout (it shows its working tree).
func (c *critReviews) heads(rv *critReview) (shown, latest string) {
	if rv.wtRepo == "" {
		return "", ""
	}
	rv.headMu.Lock()
	stale := time.Since(rv.headAt) >= c.look
	rv.headMu.Unlock()
	if stale {
		tip, _ := reviewTip(rv.ctx, rv.critJob)
		rv.noteHead(tip)
	}
	rv.headMu.Lock()
	defer rv.headMu.Unlock()
	return rv.served, rv.head
}

// reviewWorktreeDir is where a PR's review worktree goes: next to the checkout it is of (as every new worktree is,
// placeWorktreeNextToRepo, so a parent dir's .envrc covers it), `<repo>-wt-review-<n>`.
func reviewWorktreeDir(checkout, prNum string) string {
	return filepath.Join(filepath.Dir(checkout), filepath.Base(checkout)+"-wt-review-"+prNum)
}

// reviewWorktree makes j's worktree (j.dir) of j.wtRepo's repository, detached at the PR branch's latest commit and
// locked with owner as its reason (the bridge's mark), or moves the one there that has that mark (a review's before, left
// by a bridge that died) to it. Anything else there, a symlink, another bridge's or the user's worktree, is never
// touched: the review is refused. baseRef is the PR's base branch as a ref (newerRef).
func reviewWorktree(ctx context.Context, j critJob, owner string) (baseRef string, err error) {
	tip, err := reviewTip(ctx, j)
	if err != nil {
		return "", fmt.Errorf("the PR's latest commit can't be read: %w", err)
	}
	if j.base != "" {
		if baseRef, _, err = newerRef(ctx, j.wtRepo, j.base); err != nil {
			return "", fmt.Errorf("the PR's base branch can't be read: %w", err)
		}
	}
	fi, err := os.Lstat(j.dir)
	if err != nil {
		_, err = gitIn(ctx, j.wtRepo, "worktree", "add", "--quiet", "--lock", "--reason", owner, "--detach", j.dir, tip)
		return baseRef, err
	}
	dirty, err := gitIn(ctx, j.dir, "status", "--porcelain")
	_, onBranch := gitIn(ctx, j.dir, "symbolic-ref", "-q", "HEAD")
	if fi.Mode()&os.ModeSymlink != 0 || err != nil || dirty != "" || onBranch == nil || !ownWorktree(ctx, j, owner) {
		return "", fmt.Errorf("%s is in the way: it isn't a review worktree this bridge made of %s", j.dir, j.wtRepo)
	}
	_, err = gitIn(ctx, j.dir, "checkout", "--quiet", "--detach", tip)
	return baseRef, err
}

// ownWorktree is whether j.dir is a worktree of j.wtRepo's repository at its top, locked with owner as its reason.
func ownWorktree(ctx context.Context, j critJob, owner string) bool {
	common := func(dir string) string {
		s, _ := gitIn(ctx, dir, "rev-parse", "--path-format=absolute", "--git-common-dir")
		return s
	}
	top, _ := gitIn(ctx, j.dir, "rev-parse", "--show-toplevel")
	gitDir, err := gitIn(ctx, j.dir, "rev-parse", "--absolute-git-dir")
	lock, _ := os.ReadFile(filepath.Join(gitDir, "locked"))
	return err == nil && top == j.dir && common(j.dir) != "" && common(j.dir) == common(j.wtRepo) && strings.TrimSpace(string(lock)) == owner
}

// releaseWorktree is a review worktree done with: removed (never with changes in it, nor one the review only joined the
// daemon of: that one's review is another's), and free for the next review of its PR.
func (c *critReviews) releaseWorktree(rv *critReview) {
	if rv.wtRepo == "" {
		return
	}
	if rv.port == 0 || rv.daemonPid != 0 {
		ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
		defer cancel()
		if ownWorktree(ctx, rv.critJob, c.owner) {
			gitIn(ctx, rv.wtRepo, "worktree", "unlock", rv.dir)
			if _, err := gitIn(ctx, rv.wtRepo, "worktree", "remove", rv.dir); err != nil {
				gitIn(ctx, rv.wtRepo, "worktree", "lock", "--reason", c.owner, rv.dir) // still the bridge's
				critLogf("the review worktree %s can't be removed: %s", rv.dir, err)
			}
		}
	}
	c.mu.Lock()
	delete(c.wtBusy, rv.dir)
	c.mu.Unlock()
}

// reviewTip is the commit a PR's review worktree shows: its branch's latest (newerRef: a worker's commits, pushed or not,
// unless origin's has gone past or apart from them); a fork's PR's as origin has it, refs/pull/<n>/head.
func reviewTip(ctx context.Context, j critJob) (string, error) {
	if j.branch == "" {
		ref := "refs/pull/" + j.prNum + "/head"
		out, err := gitIn(ctx, j.wtRepo, "ls-remote", "origin", ref)
		tip, _, _ := strings.Cut(out, "\t")
		if err != nil || !oidRe.MatchString(tip) {
			return "", fmt.Errorf("origin has no %s", ref)
		}
		if _, err := gitIn(ctx, j.wtRepo, "cat-file", "-e", tip+"^{commit}"); err != nil {
			if _, err := gitIn(ctx, j.wtRepo, "fetch", "--quiet", "--no-tags", "--no-write-fetch-head", "origin", tip); err != nil {
				return "", err
			}
		}
		return tip, nil
	}
	_, tip, err := newerRef(ctx, j.wtRepo, j.branch)
	return tip, err
}

// a commit's id, as git gives it (sha1 or sha256)
var oidRe = regexp.MustCompile(`^[0-9a-f]{40}([0-9a-f]{24})?$`)

// newerRef is a branch's ref in repo that the review takes, once origin's has been fetched (into origin/<branch>, whatever
// the clone's refspec, a single-branch one's too; no FETCH_HEAD written, the user's own): the local one where it has
// origin's (work done here, pushed or not) or origin's is missing, else origin's (the local one behind, or apart from it:
// a stale branch of that name, a PR rebased elsewhere). Its name as crit takes it (`b` or `origin/b`), and its commit.
func newerRef(ctx context.Context, repo, branch string) (ref, commit string, err error) {
	gitIn(ctx, repo, "fetch", "--quiet", "--no-tags", "--no-write-fetch-head", "origin", "+refs/heads/"+branch+":refs/remotes/origin/"+branch)
	local, _ := gitIn(ctx, repo, "rev-parse", "--verify", "--quiet", "refs/heads/"+branch+"^{commit}")
	remote, _ := gitIn(ctx, repo, "rev-parse", "--verify", "--quiet", "refs/remotes/origin/"+branch+"^{commit}")
	switch {
	case local == "" && remote == "":
		return "", "", fmt.Errorf("no branch %s, here or on origin", branch)
	case remote == "":
		return branch, local, nil
	case local == "":
		return "origin/" + branch, remote, nil
	}
	if _, err := gitIn(ctx, repo, "merge-base", "--is-ancestor", remote, local); err == nil {
		return branch, local, nil
	}
	return "origin/" + branch, remote, nil
}

// gitIn runs git in dir, no prompt: its output, trimmed. Its error is git's exit, never its words (a remote's url may
// carry a credential). Cut short (ctx), it gets a SIGTERM, on which git removes its lock files and a worktree half made.
func gitIn(ctx context.Context, dir string, args ...string) (string, error) {
	ctx, cancel := context.WithTimeout(ctx, 60*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, "git", append([]string{"-C", dir}, args...)...)
	cmd.Env = append(os.Environ(), "GIT_TERMINAL_PROMPT=0")
	cmd.Cancel = func() error { return cmd.Process.Signal(syscall.SIGTERM) }
	cmd.WaitDelay = 5 * time.Second
	out, err := cmd.Output()
	if err != nil {
		return "", fmt.Errorf("git %s: %w", args[0], err)
	}
	return strings.TrimSpace(string(out)), nil
}

// watchIdle stops rv once no request has been in flight for c.idle.
func (c *critReviews) watchIdle(rv *critReview) {
	t := time.NewTicker(c.idle / 4)
	defer t.Stop()
	for {
		select {
		case <-rv.done:
			return
		case <-t.C:
			if rv.busy.Load() == 0 && time.Duration(nowMs()-rv.last.Load())*time.Millisecond >= c.idle {
				critLogf("review %s idle: stopping it", rv.id)
				rv.stop()
				return
			}
		}
	}
}

// stop ends rv: its round's client (SIGTERM: the first one stops the daemon it started), killed if it is still there 2 s
// on, and the wait for an agent's turn between two rounds; ended stops the daemon. Nothing is handed over: the user
// didn't finish it (what was written stays in crit's review, for its next opening).
func (rv *critReview) stop() {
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
func (c *critReviews) nextRound(rv *critReview, cmd *exec.Cmd, stderr *critStderr) bool {
	// a failed start, a joined daemon's review (its own crit gets it), a stop, a crash
	if rv.err != nil || rv.daemonPid == 0 || rv.port == 0 || rv.ctx.Err() != nil || !cmd.ProcessState.Success() {
		return false
	}
	if stderr.approved() { // crit's client stops its daemon itself
		c.handOver(rv, critApproved(rv.critJob, pushBranch(rv.critJob)), false)
		return false
	}
	// its daemon gone before Finish Review (`crit stop`, a crash): crit's client ends with 0 then too
	probe := &http.Client{Timeout: 2 * time.Second}
	resp, err := probe.Get(fmt.Sprintf("http://127.0.0.1:%d/api/session", rv.port))
	if err != nil {
		return false
	}
	resp.Body.Close()
	c.handOver(rv, c.finished(rv), true)
	return rv.ctx.Err() == nil
}

// ended is rv over (an Approve, a stop, a crash): the daemon its first client started is stopped, and rv forgotten.
func (c *critReviews) ended(rv *critReview) {
	rv.cancel()
	c.mu.Lock()
	if c.byID[rv.id] == rv {
		delete(c.byKey, rv.key)
		delete(c.byID, rv.id)
	}
	c.mu.Unlock()
	if rv.daemonPid != 0 && rv.port != 0 {
		// as `crit stop` asks it: no Origin, and the pid it must be (a port since taken by another is left alone)
		cl := &http.Client{Timeout: 2 * time.Second}
		if resp, err := cl.Post(fmt.Sprintf("http://127.0.0.1:%d/api/shutdown?pid=%d", rv.port, rv.daemonPid), "application/json", nil); err == nil {
			resp.Body.Close()
		}
	}
	rv.moveMu.Lock() // a move on its way ends first
	c.releaseWorktree(rv)
	rv.moveMu.Unlock()
	close(rv.done)
	if rv.port != 0 {
		critLogf("review %s ended", rv.id)
	}
	c.onChange()
}

// running is the review of a Desk's PR that runs (or starts), wherever it was started; nil: none.
func (c *critReviews) running(desk, url string) *critReview {
	c.mu.Lock()
	defer c.mu.Unlock()
	for _, rv := range c.byID {
		if rv.paneID == "" && rv.desk == desk && rv.url == url {
			return rv
		}
	}
	return nil
}

// errReviewBusy: the checkout is in review already, for another agent or to-do item.
var errReviewBusy = errors.New("this checkout is in review already, for another agent or to-do item: stop that review first (its menu's Stop review)")

// critComment is one of a finished round's open comments, as `crit comments --json` gives them (review-level first),
// with its thread.
type critComment struct {
	ID      string `json:"id"`
	Scope   string `json:"scope"` // review, file or line
	Path    string `json:"path"`
	Start   int    `json:"start_line"`
	End     int    `json:"end_line"`
	Body    string `json:"body"`
	Replies []struct {
		Author string `json:"author"`
		Body   string `json:"body"`
	} `json:"replies"`
}

// finished is the message of rv's Finish Review: its open comments (`crit comments --json`: crit's handoff for an agent,
// without its instructions, which have the agent run the next round itself), each where it is.
func (c *critReviews) finished(rv *critReview) string {
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, c.bin, "comments", "--json", "--session", rv.session)
	cmd.Dir, cmd.Env = rv.dir, critEnv(rv.account)
	out := &cappedBuffer{max: 4 << 20}
	cmd.Stdout = out
	var comments []critComment
	if err := cmd.Run(); err != nil || json.Unmarshal([]byte(out.String()), &comments) != nil {
		// the review is crit's still (its review file): say there is one
		return critHead(rv.of) + ": its comments couldn't be read here; `crit comments --session " + rv.session + "` has them."
	}
	return critMessage(rv.of, rv.session, critNext(rv.critJob, pushBranch(rv.critJob)), comments)
}

// critNext is where a round's next one looks, for its message: a checkout as it is then (crit reads it again); on a
// branch its Approve pushes (push: pushBranch's), its fixes committed before they are answered and not pushed until
// then, as crit's page opens on the branch's commits (its Branch scope) and would not show one left uncommitted.
// Elsewhere (origin's default branch, a detached HEAD) crit has no Branch scope, its page opens on All, and a commit
// would never be pushed: committed or not. A review worktree of the bridge's (reviewWorktree) shows its branch's latest
// commit, the local one or origin's (moveReview): the fixes committed, unpushed; a fork's PR's as pushed.
func critNext(j critJob, push string) string {
	if j.wtRepo != "" && j.branch == "" {
		return "Push your fixes to the PR's branch before you answer, with the commit's hash in your answer: the review shows " +
			"the PR as pushed, and moves to it as you answer."
	}
	if j.wtRepo != "" {
		return "Commit your fixes on the branch " + shellWord(j.branch) + " before you answer, with the commit's hash in your answer: the " +
			"review shows that branch's latest commit (in this repository, or origin's if newer), and moves to it as you answer. " +
			"Don't push: my Approve is the go-ahead."
	}
	if push == "" {
		return "Make your changes in " + j.dir + ": the next round shows it as it is then, committed or not. Don't push."
	}
	return "Make your changes in " + j.dir + " and commit them before you answer, with the commit's hash in your answer: " +
		"the next round shows the checkout as it is then. Don't push: my Approve is the go-ahead."
}

// critApproved is an Approve's message: with a branch to push (pushBranch), the go-ahead to commit what is left and push
// that branch to origin, unasked, and nothing more.
func critApproved(j critJob, push string) string {
	s := critHead(j.of) + ": approved."
	if push == "" {
		return s
	}
	where := "in " + j.dir
	if j.wtRepo != "" { // the review's worktree is the bridge's: the branch is the agent's
		where = "on " + shellWord(push)
	}
	return s + " That is your go-ahead, don't ask: commit anything left " + where + ", push it with `git push origin " + shellWord(push) +
		"`, and tell me the hash you pushed. Nothing more: no merge, no force push, no other branch or remote."
}

// a word a shell takes as it is
var plainWordRe = regexp.MustCompile(`^[A-Za-z0-9._/-]+$`)

// shellWord is s as one word of a shell command: as it is when plain, else single-quoted (a branch may have a `$`, a `'`…).
func shellWord(s string) string {
	if plainWordRe.MatchString(s) {
		return s
	}
	return "'" + strings.ReplaceAll(s, "'", `'\''`) + "'"
}

// pushBranch is the branch an Approve has the agent push to origin: the reviewed checkout's own (a review worktree's: its PR's),
// when it is on a branch, not origin's default (main or master, where origin/HEAD isn't set); "" for none (a detached
// HEAD too, and a name git push would take for an option or a forced refspec: a leading - or +).
func pushBranch(j critJob) string {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	out, err := exec.CommandContext(ctx, "git", "-C", j.dir, "symbolic-ref", "--short", "-q", "HEAD").Output()
	b := strings.TrimSpace(string(out))
	if j.wtRepo != "" { // a review worktree of the bridge's (detached): the PR's branch (none: a fork's)
		b, err = j.branch, nil
	}
	if err != nil || b == "" || strings.ContainsAny(b[:1], "-+") { // an option, a forced refspec
		return ""
	}
	if def := originDefault(j.dir); b == def || def == "" && (b == "main" || b == "master") {
		return ""
	}
	return b
}

// originDefault is origin's default branch in dir's checkout, as its origin/HEAD says ("": not set).
func originDefault(dir string) string {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	out, _ := exec.CommandContext(ctx, "git", "-C", dir, "symbolic-ref", "--short", "-q", "refs/remotes/origin/HEAD").Output()
	return strings.TrimPrefix(strings.TrimSpace(string(out)), "origin/")
}

// critLogf logs a line of the reviews' with its time (bridge.log's lines have none), so a review's lines are its timeline.
func critLogf(format string, a ...any) {
	logf("[crit] "+time.Now().Format(time.RFC3339)+" "+format, a...)
}

// critHead is a finished review's message's first words: whose review it is, of what, and that yoicks sent it.
func critHead(of string) string {
	return "My review of " + of + " in crit (yoicks sent it at Finish Review)"
}

// critMessage is a finished round as its message: what was reviewed, each open comment by its file and lines, its id and
// its thread, then where the next round looks (next) and how to answer them in crit's session (not in the chat, as
// crit's own handoff asks), and not to run crit's next round, which yoicks does, nor share or push anything.
func critMessage(of, session, next string, comments []critComment) string {
	var b strings.Builder
	switch len(comments) {
	case 0:
		return critHead(of) + ": no open comments."
	case 1:
		b.WriteString(critHead(of) + ": 1 comment.")
	default:
		fmt.Fprintf(&b, "%s: %d comments.", critHead(of), len(comments))
	}
	indent := func(s string) string { return strings.ReplaceAll(strings.TrimSpace(s), "\n", "\n    ") }
	for _, cm := range comments {
		where := "overall"
		switch {
		case cm.Path != "" && cm.Start > 0 && cm.End > cm.Start:
			where = fmt.Sprintf("%s:%d-%d", cm.Path, cm.Start, cm.End)
		case cm.Path != "" && cm.Start > 0:
			where = fmt.Sprintf("%s:%d", cm.Path, cm.Start)
		case cm.Path != "":
			where = cm.Path
		}
		b.WriteString("\n- " + where + " [" + cm.ID + "]: " + strings.ReplaceAll(strings.TrimSpace(cm.Body), "\n", "\n  "))
		for _, r := range cm.Replies {
			b.WriteString("\n  ↳ " + cmp.Or(r.Author, "reply") + ": " + indent(r.Body))
		}
	}
	reply := "crit comment --session " + session + " --author '<your name>'"
	b.WriteString("\n" + next + " Answer each in crit, not here: `" + reply + " --reply-to <id> '<what you did, or why not>'`" +
		" (several at once: `" + reply + " --json --file <a file of [{\"reply_to\": \"<id>\", \"body\": \"…\"}]>`)." +
		" Leave resolving them to me. Don't run `crit` itself, nor `crit share` or `crit push`: yoicks starts the next round in my tab.")
	return b.String()
}

// handOver gives a finished round's message to whom it is for (with turn: back once that agent's turn on it has ended),
// else keeps it for the app.
func (c *critReviews) handOver(rv *critReview, text string, turn bool) {
	if c.deliver != nil && c.deliver(rv.ctx, rv, text, turn) {
		critLogf("review %s: its comments were sent", rv.id)
		return
	}
	if rv.ctx.Err() != nil { // stopped meanwhile: nothing to keep
		return
	}
	critLogf("review %s: no one could take its comments; the app shows them", rv.id)
	c.mu.Lock()
	// an id of its own: the review goes on (its Stop isn't this one's Dismiss)
	c.undelivered = append(c.undelivered, critUndelivered{ID: randomHex(8), PaneID: rv.paneID, Desk: rv.desk, URL: rv.url, Text: text})
	c.saveUndelivered()
	c.mu.Unlock()
	c.onChange()
}

// dismiss ends the review id: Stop on one running, Dismiss on one no one took; false when there is none.
func (c *critReviews) dismiss(id string) bool {
	c.mu.Lock()
	rv := c.byID[id]
	i := slices.IndexFunc(c.undelivered, func(u critUndelivered) bool { return u.ID == id })
	if i >= 0 {
		c.undelivered = slices.Delete(c.undelivered, i, i+1)
		c.saveUndelivered()
	}
	c.mu.Unlock()
	if rv != nil {
		rv.stop()
	}
	if i >= 0 {
		c.onChange()
	}
	return rv != nil || i >= 0
}

// deliverReview gives a finished round's message to whom it is for: the agent it was started on (herdr's agent.prompt,
// which refuses an agent at a dialog rather than press Enter into it); for a PR, the worker its to-do item names, else
// its Desk while it runs (as the user's message; not with a question open). With turn, an agent's comes back once its
// turn on it has ended (or ctx has), its replies in by then; a Desk's at once (it has no shell: a worker of its answers
// them). False: no one took it.
func (s *server) deliverReview(ctx context.Context, rv *critReview, text string, turn bool) bool {
	// only to an agent of the review's account (the pane may run another's by now; a name may be another's worker)
	prompt := func(target string) bool {
		pane, err := ownAgentPane(s.rpc, target, rv.account)
		if err != nil {
			return false
		}
		if turn {
			return s.promptTurn(ctx, pane, text)
		}
		_, err = s.rpc("agent.prompt", map[string]any{"target": pane, "text": text})
		return err == nil
	}
	if rv.paneID != "" {
		return prompt(rv.paneID)
	}
	if rv.worker != "" && prompt(rv.worker) { // herdr's target: the agent's name
		return true
	}
	if h := s.headless[rv.desk]; h != nil {
		if _, running := h.view(); running {
			return h.Send(text, nil, nil, "") == nil
		}
	}
	return false
}

// promptTurn gives the agent in pane text, back once the turn it starts has ended (herdr's edge wait, on a connection
// with no deadline; or once ctx has ended): false when it never got it (refused; or submitted and never taken up, its
// input box then cleared: takeUp; or herdr went away, a restart, with the agent not on it).
func (s *server) promptTurn(ctx context.Context, pane, text string) bool {
	settled := []string{"done", "idle"}
	look := func() (status string, completions float64, err error) {
		raw, err := s.rpc("agent.get", map[string]any{"target": pane})
		a := agentFromResult(raw)
		status, _ = a["agent_status"].(string)
		return status, num(a["completion_seq"]), err
	}
	st, before, lookErr := look() // its last turn's end so far: one on this text ends later
	idleBefore := lookErr == nil && (st == "idle" || st == "done")
	_, err := s.client.Wait(ctx, "agent.prompt", map[string]any{"target": pane, "text": text, "wait": map[string]any{"until": settled}})
	if err == nil || ctx.Err() != nil {
		return true
	}
	switch code := herdrCode(err); {
	case code == "agent_prompt_stalled": // submitted, its Enter dropped: Enter again, then its turn's end
		if err := takeUp(s.rpc, pane); err != nil && err != errEnded {
			return false
		}
	case code == "agent_not_running": // it ended on it
		return true
	case errors.Is(err, errNoAnswer): // it went out, and herdr went away before answering (a restart mid-turn): the
		// agent tells, once herdr is back (5 s at most)
		status, after, err := look()
		for end := time.Now().Add(5 * time.Second); err != nil && ctx.Err() == nil && time.Now().Before(end); {
			select {
			case <-ctx.Done():
				continue
			case <-time.After(500 * time.Millisecond):
			}
			status, after, err = look()
		}
		switch {
		case ctx.Err() != nil: // stopped meanwhile: as above, nothing to hand over
			return true
		// its turn on it ended while herdr was away; not one it was on already (a completion of that one says nothing)
		case err == nil && idleBefore && after > before:
			return true
		case err != nil || (status != "working" && status != "blocked"):
			return false
		}
	default: // refused, or herdr unreachable before it went out
		return false
	}
	s.client.Wait(ctx, "agent.wait", map[string]any{"target": pane, "until": settled})
	return true
}

// stopAll stops every review; the wait (≤ 2.5 s) is the func it returns.
func (c *critReviews) stopAll() (wait func()) {
	c.mu.Lock()
	var all []*critReview
	for _, rv := range c.byID {
		all = append(all, rv)
	}
	c.mu.Unlock()
	for _, rv := range all {
		rv.stop()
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

// ── routes ───────────────────────────────────────────────────────────────────

// critRoute is POST /api/crit: {paneId} or {desk, url}; answers {id, open}: open is the review's page with a one-time
// code, for a tab of its own (critProxy trades it for the cookie).
func (s *server) critRoute(w http.ResponseWriter, r *http.Request) {
	if s.crits.bin == "" {
		jsonError(w, http.StatusNotFound, "crit_missing", "crit isn't installed on this PC (github.com/tomasz-tomczyk/crit)")
		return
	}
	body := readBody(w, r)
	if body == nil {
		return
	}
	j, status, code, msg := s.critTarget(body)
	if status != 0 {
		jsonError(w, status, code, msg)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), s.crits.startTimeout+5*time.Second)
	defer cancel()
	rv, err := s.crits.open(ctx, j)
	if err == errReviewBusy && s.critOrphaned(rv) {
		// the review holding the checkout is of an agent or item gone (no menu left to stop it from): it gives way
		critLogf("review %s: its agent or to-do item is gone; stopping it for a new one", rv.id)
		rv.stop()
		select {
		case <-rv.done:
		case <-time.After(3 * time.Second):
		}
		rv, err = s.crits.open(ctx, j)
	}
	if err == errReviewBusy {
		jsonError(w, http.StatusConflict, "review_open", err.Error())
		return
	}
	if err != nil {
		jsonError(w, http.StatusBadGateway, "crit_failed", err.Error())
		return
	}
	jsonOK(w, okWith(struct {
		ID   string `json:"id"`
		Open string `json:"open"`
	}{rv.id, "/crit/" + rv.id + "/?code=" + rv.code()}))
}

// critOrphaned is whether the app has nothing left to stop rv from: its agent's pane has no agent now, or its PR is on its
// Desk's to-do list no more.
func (s *server) critOrphaned(rv *critReview) bool {
	select { // only one that has started (a start in flight is its own requester's to see through)
	case <-rv.ready:
		if rv.err != nil {
			return false
		}
	default:
		return false
	}
	if rv.paneID != "" {
		st := s.client.State()
		p := (*PaneNode)(nil)
		if st != nil {
			p = st.Pane(rv.paneID)
		}
		return p == nil || p.Agent == nil
	}
	return !slices.ContainsFunc(s.todos.Items(rv.desk), func(it TodoItem) bool { return it.URL != nil && prURL(*it.URL) == rv.url })
}

// critDeleteRoute is DELETE /api/crit/<id>: Stop on a review running (nothing is handed over), Dismiss on one no one took.
func (s *server) critDeleteRoute(w http.ResponseWriter, id string) {
	if !s.crits.dismiss(id) {
		jsonError(w, http.StatusNotFound, "not_found", "no review "+id)
		return
	}
	jsonOK(w, okWith(struct{}{}))
}

// critTarget is what a review request is of and for, or why there is none (status ≠ 0).
func (s *server) critTarget(body map[string]any) (j critJob, status int, code, msg string) {
	st := s.client.State()
	if st == nil {
		return j, http.StatusBadGateway, "unavailable", "herdr not connected"
	}
	if id, ok := body["paneId"].(string); ok {
		p := st.Pane(id)
		if p == nil || p.Agent == nil {
			return j, http.StatusNotFound, "not_found", "no agent in pane " + id
		}
		where := p.LaunchCwd
		if where == nil {
			where = p.Cwd
		}
		if where != nil {
			j.dir = gitTop(*where)
		}
		if j.dir == "" {
			return j, http.StatusBadRequest, "not_a_repo", "the agent isn't in a git checkout"
		}
		j.account, _ = paneAccount(s.rpc, id)
		if j.account == "" {
			return j, http.StatusForbidden, "account_unknown", "the agent's Claude account can't be read"
		}
		if d := dirAccount(j.dir); d != "" && d != j.account {
			return j, http.StatusForbidden, "account_mismatch", "its directory belongs to another Claude account"
		}
		j.args, j.paneID, j.of = []string{"--no-open"}, id, "the changes in "+j.dir
		for _, d := range s.cfg.Orchestrators { // the Desk of its account: where the app shows it if no one takes it
			if s.headless[d.Name].account() == j.account {
				j.desk = d.Name
				break
			}
		}
		return j, 0, "", ""
	}
	desk, _ := body["desk"].(string)
	if old, _ := body["home"].(string); desk == "" { // an app from before Homes were Desks, until it reloads
		desk = old
	}
	link, _ := body["url"].(string)
	h := s.headless[desk]
	if h == nil {
		return j, http.StatusNotFound, "not_found", "no Desk named " + desk
	}
	pr := prURL(link)
	if pr == "" {
		return j, http.StatusBadRequest, "invalid_params", "paneId, or desk and a github.com PR url"
	}
	if rv := s.crits.running(desk, pr); rv != nil { // the one running, wherever it was started
		return rv.critJob, 0, "", ""
	}
	parts := strings.Split(strings.TrimPrefix(pr, "https://github.com/"), "/") // owner, repo, pull, n
	j.account, j.desk, j.url, j.of = h.account(), desk, pr, pr
	for _, it := range s.todos.Items(desk) { // its worker: the one its to-do item names
		if it.URL != nil && prURL(*it.URL) == pr && it.Agent != nil {
			j.worker = *it.Agent
		}
	}
	cs := checkoutsOf(st, parts[0], parts[1])
	var branch, base string
	var fork, told bool
	if len(cs) > 0 {
		branch, base, fork, told = prRefs(pr)
	}
	mismatch := false
	// the checkout on its branch (its worker's) first, reviewed as it is, as an agent's; else a worktree of the bridge's
	// (reviewWorktree) next to the first checkout of its repo, on the branch's latest commit: crit re-reads a checkout each
	// round, where `crit --pr` keeps the head it fetched at its start
	for _, local := range []bool{true, false} {
		for _, w := range cs {
			if (!fork && branch != "" && w.Branch != nil && *w.Branch == branch) != local {
				continue
			}
			if a := dirAccount(w.CheckoutPath); a != "" && a != j.account {
				mismatch = true
				continue
			}
			if !told {
				return j, http.StatusBadGateway, "gh_failed", "gh can't say the branches of " + pr
			}
			j.args = []string{"--no-open"}
			if !local {
				j.dir, j.wtRepo, j.prNum, j.base = reviewWorktreeDir(w.CheckoutPath, parts[3]), w.CheckoutPath, parts[3], base
				if !fork {
					j.branch = branch
				}
				return j, 0, "", ""
			}
			j.dir = w.CheckoutPath
			// against the PR's base where crit would take another (origin's default branch, else main): a stacked PR's
			if base != cmp.Or(originDefault(w.CheckoutPath), "main") {
				j.base = base
			}
			return j, 0, "", ""
		}
	}
	if mismatch {
		return j, http.StatusForbidden, "account_mismatch", "the checkouts of " + parts[0] + "/" + parts[1] + " belong to another Claude account"
	}
	return j, http.StatusNotFound, "no_checkout", "no checkout of " + parts[0] + "/" + parts[1] + " is open in herdr"
}

// gitTop is the top of the checkout dir is in ("": none).
func gitTop(dir string) string {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	out, err := exec.CommandContext(ctx, "git", "-C", dir, "rev-parse", "--show-toplevel").Output()
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(out))
}

// prRefs is a PR's head and base branches as the user's gh says, and whether it is a fork's (whose branch no checkout here
// is on); told: gh said, branch names git can't take for an option.
func prRefs(pr string) (head, base string, fork, told bool) {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	out, err := exec.CommandContext(ctx, "gh", "pr", "view", pr, "--json", "headRefName,baseRefName,isCrossRepository",
		"--jq", `.headRefName + " " + .baseRefName + " " + (.isCrossRepository | tostring)`).Output()
	f := strings.Fields(string(out)) // a branch's name has no space
	if err != nil || len(f) != 3 || strings.HasPrefix(f[0], "-") || strings.HasPrefix(f[1], "-") {
		return "", "", false, false
	}
	return f[0], f[1], f[2] == "true", true
}

// checkoutsOf is the checkouts of owner/repo among herdr's workspaces (by their origin's last two parts: an ssh
// alias for github.com names it too), each once, the main ones first.
func checkoutsOf(st *State, owner, repo string) []WorktreeInfo {
	origin := map[string]bool{} // by repo key: whether its origin is owner/repo
	var main, linked []WorktreeInfo
	seen := map[string]bool{}
	for _, ws := range st.Workspaces {
		wt := ws.Worktree
		if wt == nil || wt.CheckoutPath == "" || seen[wt.CheckoutPath] {
			continue
		}
		seen[wt.CheckoutPath] = true
		is, known := origin[wt.RepoKey]
		if !known {
			ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			out, err := exec.CommandContext(ctx, "git", "-C", wt.CheckoutPath, "remote", "get-url", "origin").Output()
			cancel()
			m := remoteRepoRe.FindStringSubmatch(strings.TrimSpace(string(out)))
			is = err == nil && m != nil && strings.EqualFold(m[1], owner) && strings.EqualFold(m[2], repo)
			origin[wt.RepoKey] = is
		}
		if !is {
			continue
		}
		if wt.IsLinkedWorktree {
			linked = append(linked, *wt)
		} else {
			main = append(main, *wt)
		}
	}
	return append(main, linked...)
}

// critProxy serves /crit/<id>/…: the review's page, to its cookie. A tab's first request, /crit/<id>/?code=…, trades
// the POST's one-time code for that cookie, and goes on to the page without it.
func (s *server) critProxy(w http.ResponseWriter, r *http.Request, pathname string) {
	id, rest, _ := strings.Cut(strings.TrimPrefix(pathname, "/crit/"), "/")
	s.crits.mu.Lock()
	rv := s.crits.byID[id]
	s.crits.mu.Unlock()
	if code := r.URL.Query().Get("code"); code != "" && rest == "" && r.Method == http.MethodGet {
		if rv == nil || !rv.useCode(code) {
			http.Error(w, "this link has been used or is too old: open the review again from the app", http.StatusNotFound)
			return
		}
		// Lax, not Strict: the tab an installed app opens may come to it as a navigation from another site
		http.SetCookie(w, &http.Cookie{Name: critCookie, Value: rv.secret, Path: "/crit/" + id + "/", HttpOnly: true, SameSite: http.SameSiteLaxMode})
		w.Header().Set("Referrer-Policy", "no-referrer")
		w.Header().Set("Cache-Control", "no-store")
		http.Redirect(w, r, "/crit/"+id+"/", http.StatusSeeOther)
		return
	}
	ck, err := r.Cookie(critCookie)
	if rv == nil || err != nil || subtle.ConstantTimeCompare([]byte(ck.Value), []byte(rv.secret)) != 1 {
		http.Error(w, "no such review (it may have ended: start it again from the app)", http.StatusNotFound)
		return
	}
	select {
	case <-rv.ready:
	default: // its POST hasn't answered yet, so nothing has its path
		http.NotFound(w, r)
		return
	}
	// the path as crit routes it: decoded (an %73hare is a share), cleaned
	p := path.Clean("/" + strings.TrimPrefix(r.URL.Path, "/crit/"+id))
	// critHeadBar's, the bridge's own: not a request of crit's page (no activity, for watchIdle)
	if p == "/.yoicks/head" || p == "/.yoicks/refresh" && r.Method == http.MethodPost {
		if p == "/.yoicks/refresh" {
			s.crits.moveReview(rv)
		}
		shown, latest := s.crits.heads(rv)
		jsonOK(w, okWith(struct {
			Shown  string `json:"shown"`
			Latest string `json:"latest"`
		}{shown, latest}))
		return
	}
	if p == "/" && r.Method == http.MethodGet { // the page loads: crit reads the worktree as it is now
		rv.noteServed()
	}
	if strings.HasPrefix(p, "/api/share") || strings.HasPrefix(p, "/api/auth") || p == "/api/shutdown" {
		http.Error(w, "not through yoicks: crit's sharing and sign-in are off here", http.StatusForbidden)
		return
	}
	// no read deadline (ServeHTTP's 5 minutes): its page's event stream stays open as long as the page does
	_ = http.NewResponseController(w).SetReadDeadline(time.Time{})
	rv.busy.Add(1)
	defer func() {
		rv.last.Store(nowMs())
		rv.busy.Add(-1)
	}()
	rv.proxy.ServeHTTP(w, r)
}
