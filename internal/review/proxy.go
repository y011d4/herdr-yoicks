package review

import (
	"bytes"
	"context"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"errors"
	"io"
	"net/http"
	"net/http/httputil"
	"net/url"
	"path"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/y011d4/herdr-yoicks/internal/model"
)

const critCookie = "yoicks_crit"

// callerHeaders keys, in a proxied request's context, the headers its answer already has from Serve's caller (the
// app's httpapi.Secure; review can't import the transport): crit's values of those are dropped.
type callerHeaders struct{}

// how long a tab has to trade its code for the cookie
var critCodeTTL = 2 * time.Minute

// critShim, first in crit's <head>: its fetch, XHR and event stream urls from the root go under /crit/<id>.
const critShim = `<script>(function(){var P=location.pathname.match(/^\/crit\/[^\/]+/)[0];` +
	`function f(u){return typeof u==="string"&&u[0]==="/"&&u[1]!=="/"&&u.indexOf(P+"/")!==0?P+u:u}` +
	`var F=window.fetch;window.fetch=function(i,o){return F.call(this,f(i),o)};` +
	`var X=XMLHttpRequest.prototype.open;XMLHttpRequest.prototype.open=function(m,u){arguments[1]=f(u);return X.apply(this,arguments)};` +
	`var E=window.EventSource;window.EventSource=function(u,c){return new E(f(u),c)};window.EventSource.prototype=E.prototype})()</script>`

// critHeadBar, after critShim in crit's <head>: for a PR's review in a worktree of the bridge's, a small bar at the page's
// bottom left with the commit the page shows (crit's names the branch, never its commit) and, once the PR's branch has a
// later one, that it is older, with a button that moves the worktree there (moveReview) and reloads the page, as crit
// redraws a page's code only at a round or a load. It reads /crit/<id>/.yoicks/head (Serve's, heads) every 10 s.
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
// run (its files, and the inline ones crit's page started with, by hash: no other inline script, handler or javascript: url),
// so what it shows of a repository or a PR can't run code there. Of other sites' images (crit 0.23.2 shows a Markdown
// file's, a comment's and the PR description's as written; 0.24.0 on, its remote_images hosts') only GitHub's load:
// github.com and *.githubusercontent.com, both ends of a blob's ?raw=true and an attachment's redirect; any other site's
// would learn who looked, and when.
func critPagePolicy(page []byte) string {
	scripts := "'self' 'wasm-unsafe-eval'"
	for _, m := range inlineScriptRe.FindAllSubmatch(page, -1) {
		if !srcAttrRe.Match(m[1]) {
			sum := sha256.Sum256(m[2])
			scripts += " 'sha256-" + base64.StdEncoding.EncodeToString(sum[:]) + "'"
		}
	}
	return "default-src 'self'; script-src " + scripts + "; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; " +
		"font-src 'self' data: https://fonts.gstatic.com; img-src 'self' data: blob: https://github.com https://*.githubusercontent.com; connect-src 'self'; " +
		"worker-src 'self' blob:; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'"
}

// Code is a new one-time code that trades for rv's cookie (Serve).
func (rv *Review) Code() string {
	rv.codesMu.Lock()
	defer rv.codesMu.Unlock()
	now := model.NowMs()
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
func (rv *Review) useCode(code string) bool {
	rv.codesMu.Lock()
	defer rv.codesMu.Unlock()
	for k, until := range rv.codes {
		if subtle.ConstantTimeCompare([]byte(k), []byte(code)) == 1 {
			delete(rv.codes, k)
			return until >= model.NowMs()
		}
	}
	return false
}

// withShim is crit's page with critShim and critHeadBar first in its <head>.
func withShim(page []byte) []byte {
	return bytes.Replace(page, []byte("<head>"), []byte("<head>"+critShim+critHeadBar), 1)
}

// pagePolicy is critPagePolicy of crit's page at target (its root url), as the proxy serves it.
func pagePolicy(cl *http.Client, target string) (string, error) {
	resp, err := cl.Get(target + "/")
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	b, err := io.ReadAll(io.LimitReader(resp.Body, 16<<20))
	if err == nil && resp.StatusCode != http.StatusOK {
		err = errors.New(resp.Status)
	}
	return critPagePolicy(withShim(b)), err
}

// newProxy is rv's page from its crit (where its daemon listens now), under /crit/<id>.
func (rv *Review) newProxy() *httputil.ReverseProxy {
	prefix := "/crit/" + rv.ID
	return &httputil.ReverseProxy{
		Rewrite: func(r *httputil.ProxyRequest) {
			port, _ := rv.daemon()
			target := &url.URL{Scheme: "http", Host: "127.0.0.1:" + strconv.Itoa(port)}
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
			// the caller's stand (the proxy adds crit's to them): crit's own would be a second value
			callers, _ := resp.Request.Context().Value(callerHeaders{}).(http.Header)
			for k := range callers {
				resp.Header.Del(k)
			}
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
			b = withShim(b)
			// its scripts as crit's page started with them (pagePolicy): a page whose differ (another crit on its port) runs none
			resp.Header.Set("Content-Security-Policy", rv.policy)
			resp.Body = io.NopCloser(bytes.NewReader(b))
			resp.ContentLength = int64(len(b))
			resp.Header.Set("Content-Length", strconv.Itoa(len(b)))
			return nil
		},
		FlushInterval: -1, // its event stream as it comes
		ErrorHandler: func(w http.ResponseWriter, _ *http.Request, _ error) {
			w.Header().Set("Content-Security-Policy", "sandbox") // the bridge's own answer (Serve took its CSP off for crit's)
			http.Error(w, "this review has ended", http.StatusBadGateway)
		},
	}
}

// Serve serves /crit/<id>/… (pathname, as escaped): the review's page, to its cookie. A tab's first request,
// /crit/<id>/?code=…, trades the POST's one-time code for that cookie, and goes on to the page without it (as does that link
// loaded again with the cookie it gave). The caller's
// headers (the app's httpapi.Secure: nosniff, no referrer, so GitHub, where a PR's images come from, isn't told the
// page's address) stand on every answer, crit's too; only the CSP is the review's own.
func (c *Reviews) Serve(w http.ResponseWriter, r *http.Request, pathname string) {
	w.Header().Set("Content-Security-Policy", "sandbox") // the bridge's own answers here: no script
	id, rest, _ := strings.Cut(strings.TrimPrefix(pathname, "/crit/"), "/")
	c.mu.Lock()
	rv := c.byID[id]
	c.mu.Unlock()
	ck, err := r.Cookie(critCookie)
	hasCookie := rv != nil && err == nil && subtle.ConstantTimeCompare([]byte(ck.Value), []byte(rv.secret)) == 1
	if code := r.URL.Query().Get("code"); code != "" && rest == "" && r.Method == http.MethodGet {
		if rv == nil || !rv.useCode(code) {
			if hasCookie { // its link loaded again where it was traded (a phone hands it from one window to another)
				http.Redirect(w, r, "/crit/"+id+"/", http.StatusSeeOther)
				return
			}
			http.Error(w, "this link has been used or is too old: open the review again from the app", http.StatusNotFound)
			return
		}
		// Lax, not Strict: the tab an installed app opens may come to it as a navigation from another site. Secure where the
		// tab came over https (tailscale serve's X-Forwarded-Proto): not over plain http, where a browser wouldn't send it back
		secure := r.TLS != nil || strings.EqualFold(r.Header.Get("X-Forwarded-Proto"), "https")
		http.SetCookie(w, &http.Cookie{Name: critCookie, Value: rv.secret, Path: "/crit/" + id + "/", HttpOnly: true, Secure: secure, SameSite: http.SameSiteLaxMode})
		w.Header().Set("Cache-Control", "no-store")
		http.Redirect(w, r, "/crit/"+id+"/", http.StatusSeeOther)
		return
	}
	if !hasCookie {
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
			c.moveReview(rv)
		}
		shown, latest := c.heads(rv)
		b, _ := model.MarshalRaw(struct {
			OK     bool   `json:"ok"`
			Shown  string `json:"shown"`
			Latest string `json:"latest"`
		}{true, shown, latest})
		w.Header().Set("Content-Type", "application/json")
		w.Write(b)
		return
	}
	if p == "/" && r.Method == http.MethodGet { // the page loads: crit reads the worktree as it is now
		rv.noteServed()
	}
	if strings.HasPrefix(p, "/api/share") || strings.HasPrefix(p, "/api/auth") || p == "/api/shutdown" {
		http.Error(w, "not through yoicks: crit's sharing and sign-in are off here", http.StatusForbidden)
		return
	}
	// no read deadline (the bridge's 5 minutes): its page's event stream stays open as long as the page does
	_ = http.NewResponseController(w).SetReadDeadline(time.Time{})
	rv.busy.Add(1)
	defer func() {
		rv.last.Store(model.NowMs())
		rv.busy.Add(-1)
	}()
	// its daemon gone (a crash): whatever answers on its port now isn't its crit, never proxied to, till crit is started again
	if _, ok := rv.live(); !ok {
		http.Error(w, "crit has stopped: the review goes on once crit has started again (reload then)", http.StatusServiceUnavailable)
		return
	}
	w.Header().Del("Content-Security-Policy") // crit's answers get theirs (newProxy's ModifyResponse)
	rv.proxy.ServeHTTP(w, r.WithContext(context.WithValue(r.Context(), callerHeaders{}, w.Header().Clone())))
}
