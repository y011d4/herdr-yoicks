package app

// An HTML page a worker made, for the user to read on their phone: a Desk's page tool copies the worker's file into its
// Desk's pages/ (publish), and /page/<id> serves it (pageRoute) in a tab of its own, with a link (pageBack) to /page/, the
// list of them all (pageList).

import (
	"errors"
	"fmt"
	"html"
	"html/template"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"syscall"
	"time"

	"github.com/y011d4/herdr-yoicks/internal/fsx"
	"github.com/y011d4/herdr-yoicks/internal/gitx"
	"github.com/y011d4/herdr-yoicks/internal/httpapi"
	"github.com/y011d4/herdr-yoicks/internal/model"
	"github.com/y011d4/herdr-yoicks/internal/worker"
)

const (
	maxPageBytes = 10 << 20
	pageKept     = 30 * 24 * time.Hour
	titleWithin  = 16 << 10 // the list reads this much of a page for its title
	maxTitle     = 120      // characters of it shown
	// pagePolicy is a page's CSP. An agent wrote it, maybe with text from anywhere, and it is in the app's own origin, so it
	// is sandboxed: an origin of its own (no token, no API) and no script; and it loads nothing but what is in the file (with
	// refusedTag's help). Scripts stay off: allowed, one can still send the page's text out (it navigates itself, or WebRTC,
	// which no CSP covers; checked in Chrome 159). A video in the file plays once tapped (the sandbox stops autoplay); a
	// playlist in its place (HLS, whose parts are elsewhere) doesn't, nor is anything fetched for it (Chrome 159 on a PC).
	// Its links work as the user taps them, in a tab of their own too.
	pagePolicy = "sandbox allow-popups allow-popups-to-escape-sandbox; default-src 'none'; style-src 'unsafe-inline'; " +
		"img-src data:; media-src data:; font-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
)

var (
	pagePath = regexp.MustCompile(`^/page/([0-9a-f]{32})$`)
	// what a page is refused for: a script, which wouldn't run, and what gets past the CSP to another host (checked in
	// Chrome 159: a <link rel=prerender> is fetched, a frame's host connected to; a srcdoc can spell either in entities)
	refusedTag = regexp.MustCompile(`(?i)<(script|link|i?frame)`)
	pageTitle  = regexp.MustCompile(`(?is)<title[^>]*>(.*?)</title`)
)

// pageBack is the link to the list a page is served with, at its end: before the doctype it would mean quirks mode. In a
// shadow tree (no script needed) the !important ones win over the page's CSS. 36px: off an iPhone's home bar, as env() is
// 0 without viewport-fit=cover; the padding: the page's end scrolls clear of it. A page wider than a phone's screen has it
// at its own far corner, out of sight at first.
const pageBack = `
<style>@media screen { html { padding-bottom: 88px !important } }</style>
<yoicks-back><template shadowrootmode="open"><style>
:host { all: initial !important; position: fixed !important; right: 16px !important; bottom: 36px !important; z-index: 2147483647 !important }
a { display: block; padding: 0 14px; border: 1px solid #8e93aa; border-radius: 23px; background: #1c1f26; color: #fff; font: 15px/44px system-ui, sans-serif; text-decoration: none }
@media print { :host { display: none !important } }
</style><a href="/page/" target="_self">← HTML pages</a></template></yoicks-back>
`

// pageRoute serves /page/<id> to the cookie the app's GET /api/state gave its browser (httpapi.SetPageCookie), as a link
// carries no token; and /page/, their list.
func (s *server) pageRoute(w http.ResponseWriter, r *http.Request, pathname string) {
	w.Header().Set("Content-Security-Policy", pagePolicy) // a refusal's too
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-DNS-Prefetch-Control", "off") // else Firefox, over http, looks up its links' hosts before a tap
	if pathname == "/page/" && httpapi.HasPageCookie(r) {
		s.pageList(w)
		return
	}
	if m := pagePath.FindStringSubmatch(pathname); m != nil && httpapi.HasPageCookie(r) {
		for _, d := range s.cfg.Orchestrators {
			if b, err := os.ReadFile(filepath.Join(d.Desk, "pages", m[1]+".html")); err == nil {
				w.Header().Set("Content-Type", "text/html; charset=utf-8")
				w.Write(b)
				io.WriteString(w, pageBack)
				return
			}
		}
	}
	http.Error(w, "No such page. It may be over 30 days old, or this browser isn't signed in to Yoicks: open the app in it, then this link again.", http.StatusNotFound)
}

// pageListHTML is the list, under pagePolicy too: no script, its style in it. A row is one link, its title's text alone.
var pageListHTML = template.Must(template.New("").Parse(`<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>HTML pages</title>
<style>
:root { color-scheme: light dark; --bg: #fff; --line: #d9dbe3; --text: #1c1f26; --dim: #5a5f72; --link: #1f5fd0 }
@media (prefers-color-scheme: dark) { :root { --bg: #111318; --line: #2e3140; --text: #e2e4ea; --dim: #8e93aa; --link: #4f8ef7 } }
body { max-width: 720px; margin: 0 auto; padding: 16px; background: var(--bg); color: var(--text); font: 15px/1.5 system-ui, sans-serif; overflow-wrap: anywhere }
h1 { margin: 0 0 12px; font-size: 18px }
a { display: block; padding: 12px 0; border-top: 1px solid var(--line); color: var(--link); text-decoration: none }
small { display: block; color: var(--dim); font-size: 13px }
</style>
<h1>HTML pages</h1>
{{range .}}<a href="{{.Path}}">{{.Title}}<small>{{.Desk}} · added {{.Added.Format "1/2 15:04"}} · until {{.Until.Format "1/2"}}</small></a>
{{else}}<p>No pages. Ask a Desk for one; each stays 30 days.</p>
{{end}}`))

// pageList answers with every Desk's pages, the newest first, but those over pageKept old.
func (s *server) pageList(w http.ResponseWriter) {
	type row struct {
		Path, Title, Desk string
		Added, Until      time.Time
	}
	var rows []row
	for _, d := range s.cfg.Orchestrators {
		dir := filepath.Join(d.Desk, "pages")
		for _, p := range pageFiles(dir) {
			if at := p.ModTime(); time.Since(at) <= pageKept {
				rows = append(rows, row{"/page/" + strings.TrimSuffix(p.Name(), ".html"), titleOf(filepath.Join(dir, p.Name())),
					model.FirstNonEmpty(d.Label, d.Name), at, at.Add(pageKept)})
			}
		}
	}
	slices.SortFunc(rows, func(a, b row) int { return b.Added.Compare(a.Added) })
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	pageListHTML.Execute(w, rows)
}

// titleOf is the title of the page at path as text, on one line, cut at maxTitle.
func titleOf(path string) string {
	var head []byte
	if f, err := os.Open(path); err == nil {
		defer f.Close()
		head, _ = io.ReadAll(io.LimitReader(f, titleWithin))
	}
	title := ""
	if m := pageTitle.FindSubmatch(head); m != nil {
		title = strings.Join(strings.Fields(html.UnescapeString(string(m[1]))), " ")
	}
	if r := []rune(title); len(r) > maxTitle {
		title = string(r[:maxTitle]) + "…"
	}
	return model.FirstNonEmpty(title, "Untitled page")
}

// pageFiles is the pages in dir, a Desk's pages/, and no other file there.
func pageFiles(dir string) (pages []os.FileInfo) {
	files, _ := os.ReadDir(dir)
	for _, e := range files {
		id, ok := strings.CutSuffix(e.Name(), ".html")
		if info, err := e.Info(); ok && err == nil && info.Mode().IsRegular() && pagePath.MatchString("/page/"+id) {
			pages = append(pages, info)
		}
	}
	return pages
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
	for _, p := range pageFiles(dir) {
		if time.Since(p.ModTime()) > pageKept {
			os.Remove(filepath.Join(dir, p.Name()))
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
