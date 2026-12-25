package app

// An HTML page a worker made, for the user to read on their phone: a Desk's page tool copies the worker's file into its
// Desk's pages/ (publish), and /page/<id> serves it (pageRoute) in a tab of its own.

import (
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"syscall"
	"time"

	"github.com/y011d4/herdr-yoicks/internal/fsx"
	"github.com/y011d4/herdr-yoicks/internal/gitx"
	"github.com/y011d4/herdr-yoicks/internal/httpapi"
	"github.com/y011d4/herdr-yoicks/internal/worker"
)

const (
	maxPageBytes = 10 << 20
	pageKept     = 30 * 24 * time.Hour
	// pagePolicy is a page's CSP. An agent wrote it, maybe with text from anywhere, and it is in the app's own origin, so it
	// is sandboxed: an origin of its own (no token, no API) and no script; and it loads nothing but what is in the file (with
	// refusedTag's help). Scripts stay off: allowed, one can still send the page's text out (it navigates itself, or WebRTC,
	// which no CSP covers; checked in Chrome 159). Its links work as the user taps them, in a tab of their own too.
	pagePolicy = "sandbox allow-popups allow-popups-to-escape-sandbox; default-src 'none'; style-src 'unsafe-inline'; " +
		"img-src data:; font-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
)

var (
	pagePath = regexp.MustCompile(`^/page/([0-9a-f]{32})$`)
	// what a page is refused for: a script, which wouldn't run, and what gets past the CSP to another host (checked in
	// Chrome 159: a <link rel=prerender> is fetched, a frame's host connected to; a srcdoc can spell either in entities)
	refusedTag = regexp.MustCompile(`(?i)<(script|link|i?frame)`)
)

// pageRoute serves /page/<id> to the cookie the app's GET /api/state gave its browser (httpapi.SetPageCookie), as a link
// carries no token.
func (s *server) pageRoute(w http.ResponseWriter, r *http.Request, pathname string) {
	w.Header().Set("Content-Security-Policy", pagePolicy) // a refusal's too
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-DNS-Prefetch-Control", "off") // else Firefox, over http, looks up its links' hosts before a tap
	if m := pagePath.FindStringSubmatch(pathname); m != nil && httpapi.HasPageCookie(r) {
		for _, d := range s.cfg.Orchestrators {
			if b, err := os.ReadFile(filepath.Join(d.Desk, "pages", m[1]+".html")); err == nil {
				w.Header().Set("Content-Type", "text/html; charset=utf-8")
				w.Write(b)
				return
			}
		}
	}
	http.Error(w, "No such page. It may be over 30 days old, or this browser isn't signed in to Yoicks: open the app in it, then this link again.", http.StatusNotFound)
}

// publish copies file, the HTML page the agent name (of the Desk's account) made, into the Desk: its path in the app.
// The Desk's pages over pageKept old go.
func (r *headlessRunner) publish(name, file string) (string, error) {
	pane, err := worker.OwnPane(r.rpc, name, r.account())
	if err != nil {
		return "", err
	}
	raw, err := r.rpc("agent.get", map[string]any{"target": pane})
	if err != nil {
		return "", err
	}
	checkout := ""
	if _, _, cwd := agentState(raw); cwd != "" { // git takes "" for the bridge's own dir
		checkout = gitx.Top(cwd)
	}
	page, err := readPage(file, checkout, os.TempDir())
	if err != nil {
		return "", err
	}
	id, dir := newBearer(), filepath.Join(r.def.Desk, "pages")
	if err := fsx.WriteIn(filepath.Join(dir, id+".html"), page); err != nil {
		return "", err
	}
	kept, _ := os.ReadDir(dir)
	for _, e := range kept {
		if !pagePath.MatchString("/page/" + strings.TrimSuffix(e.Name(), ".html")) {
			continue // not a page of its own
		}
		if info, err := e.Info(); err == nil && time.Since(info.ModTime()) > pageKept {
			os.Remove(filepath.Join(dir, e.Name()))
		}
	}
	return "/page/" + id, nil
}

// readPage is the HTML page at path, a regular file in one of dirs ("": none): os.Root lets no .. or symlink on the way
// lead out of it. What it checks is what it read, once, so a file changed meanwhile is never copied unchecked.
func readPage(path string, dirs ...string) ([]byte, error) {
	for _, dir := range dirs {
		rel, err := filepath.Rel(dir, path)
		if dir == "" || err != nil || !filepath.IsLocal(rel) {
			continue
		}
		root, err := os.OpenRoot(dir)
		if err != nil {
			return nil, err
		}
		defer root.Close()
		f, err := root.OpenFile(rel, os.O_RDONLY|syscall.O_NONBLOCK, 0) // a pipe isn't waited on
		if err != nil {
			return nil, err
		}
		defer f.Close()
		if info, err := f.Stat(); err != nil || !info.Mode().IsRegular() {
			return nil, errors.New("refused: not a regular file: " + path)
		}
		b, err := io.ReadAll(io.LimitReader(f, maxPageBytes+1))
		switch {
		case err != nil:
			return nil, err
		case len(b) > maxPageBytes:
			return nil, fmt.Errorf("refused: over %d MB: %s", maxPageBytes>>20, path)
		case !strings.HasPrefix(http.DetectContentType(b), "text/html"):
			return nil, errors.New("refused: not an HTML page (one starts with <!doctype html>): " + path)
		case refusedTag.Match(b):
			return nil, errors.New("refused: it has a <script>, <link> or <iframe>: have it made without them (styles in a <style>, a chart as inline SVG, <details> to fold)")
		}
		return b, nil
	}
	return nil, fmt.Errorf("refused: %s is neither in the worker's checkout nor in %s", path, os.TempDir())
}
