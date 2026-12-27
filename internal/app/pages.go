package app

// An HTML page a worker made, for the user to read on their phone: a Desk's page tool copies the worker's file into its
// Desk's pages/ (publish), as a new page or a new version of one, and /page/<id> serves the latest (pageRoute) in a tab of
// its own, /page/<id>/<n> an older one, with a link (pageBack) to /page/, the list of them all (pageList), where the user
// deletes them. The app lists a Desk's own (pagesRoute), and deletes them too (pageDeleteRoute).

import (
	"cmp"
	"errors"
	"fmt"
	"html"
	"html/template"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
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
	pageKept     = 30 * 24 * time.Hour // from its last update
	keptVersions = 10                  // of one page, the latest among them
	titleWithin  = 16 << 10            // the list reads this much of a page for its title
	maxTitle     = 120                 // characters of it shown
	// pagePolicy is a page's CSP. An agent wrote it, maybe with text from anywhere, and it is in the app's own origin, so it
	// is sandboxed: an origin of its own (no token, no API) and no script; and it loads nothing but what is in the file (with
	// refusedTag's and mediaFile's help). A video in the file plays once tapped (the sandbox stops autoplay). Its links
	// work as the user taps them, in a tab of their own too.
	pagePolicy = "sandbox allow-popups allow-popups-to-escape-sandbox; default-src 'none'; style-src 'unsafe-inline'; " +
		"img-src data:; media-src data:; font-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
	// scriptPolicy is the CSP of a page whose script runs (letScript): never without the Connection-Allowlist beside it, as
	// the CSP alone lets a navigation out, WebRTC and an early connection (Chrome 159; the e2e's G1 tries each kind). Neither
	// is about another app a tap may open (Android's intent:). No media-src: a script makes what mediaFile never saw.
	scriptPolicy = "sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox; default-src 'none'; script-src 'unsafe-inline'; " +
		"style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
	// listPolicy is the list's, which the bridge writes: no script either, but the app's origin, as its form needs (fromList)
	listPolicy = "sandbox allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox; default-src 'none'; " +
		"style-src 'unsafe-inline'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'"
)

var (
	pagePath = regexp.MustCompile(`^/page/([0-9a-f]{32})(?:/([1-9][0-9]{0,5}))?$`)
	pageFile = regexp.MustCompile(`^([0-9a-f]{32})(?:\.([0-9]{6}))?\.html$`)
	// what a page is refused for: a script's file, which wouldn't load, and what gets past the CSP to another host (checked in
	// Chrome 159: a <link rel=prerender> is fetched, a frame's host connected to; a srcdoc can spell either in entities)
	refusedTag = regexp.MustCompile(`(?i)<((link|i?frame)[\s/>]|script[^>]*\ssrc)`)
	scriptTag  = regexp.MustCompile(`(?i)<script`)
	playerTag  = regexp.MustCompile(`(?i)<(video|audio)[\s/>]`)
	mediaTag   = regexp.MustCompile(`(?i)<(video|audio|source)[\s/>]`)
	// mediaFile is a mediaTag that reads one way only, its src (if any) an mp4, webm, ogg, mp3 or wav by its first bytes:
	// in a playlist's place (HLS), a phone could fetch the parts it names, from anywhere
	mediaFile = regexp.MustCompile(`(?i)<(?:video|audio|source)(?:\s+(?:src="data:(?:video|audio)/(?:mp4|webm|ogg|mpeg|wav);(?-i:base64,(?:AAAA[\w+/]{2}Z0eX|GkXfo|T2dnU|SUQz|//[I-Po-v]|UklGR))[\w+/=]*"|` +
		`(?:[a-rt-z][\w-]*|style|srcset|sizes)(?:=(?:"[^"]*"|'[^']*'|[^\s"'<>=\x60]+))?))*\s*/?>`)
	// allowlisted is the Sec-CH-UA of a browser the Connection-Allowlist was seen to work in: Chromium 159 on (151 ignores it)
	allowlisted = regexp.MustCompile(`"Chromium";v="(159|1[6-9]\d|[2-9]\d\d)"`)
	// plainHost is a Host the allowlist's pattern takes as it is (an IPv6 address doesn't parse: Chrome 159 then lets nothing
	// through, the page's own links neither)
	plainHost = regexp.MustCompile(`^[\w.-]+(:\d+)?$`)
	pageTitle = regexp.MustCompile(`(?is)<title[^>]*>(.*?)</title`)
)

// pagesMu: one look at the pages at a time, with the change or the read it is for.
var pagesMu sync.Mutex

// page is a page in a Desk's pages/: its versions, the latest last. That one is <id>.html, as a page never updated is; an
// older one is <id>.<its number, six digits>.html. (Without an <id>.html, as an update cut short leaves it, the last of
// those is the latest.)
type page struct {
	ID       string
	Versions []pageVersion
}

type pageVersion struct {
	N    int
	path string
	At   time.Time
}

func (p page) Latest() (v pageVersion) {
	if len(p.Versions) > 0 {
		v = p.Versions[len(p.Versions)-1]
	}
	return v
}

func (p page) Until() time.Time { return p.Latest().At.Add(pageKept) }

// drop deletes the n oldest versions, the oldest first, up to one that can't go: what is left is still the page.
func (p page) drop(n int) {
	for _, v := range p.Versions[:n] {
		if os.Remove(v.path) != nil {
			return
		}
	}
}

// pageBack is the link to the list a page is served with, at its end: before the doctype it would mean quirks mode. In a
// shadow tree (no script needed) the !important ones win over the page's CSS. 36px: off an iPhone's home bar, as env() is
// 0 without viewport-fit=cover; the padding: the page's end scrolls clear of it. A page wider than a phone's screen has it
// at its own far corner, out of sight at first. A page with older versions has them beside it, folded: a <details>.
var pageBack = template.Must(template.New("").Parse(`
<style>@media screen { html { padding-bottom: 88px !important } }</style>
<yoicks-back><template shadowrootmode="open"><style>
:host { all: initial !important; position: fixed !important; right: 16px !important; bottom: 36px !important; z-index: 2147483647 !important }
a, summary { display: block; padding: 0 14px; border: 1px solid #8e93aa; border-radius: 23px; background: #1c1f26; color: #fff; font: 15px/44px system-ui, sans-serif; text-decoration: none }
@media print { :host { display: none !important } }
</style>{{if gt (len .Versions) 1}}<style>
@media screen { :host { display: flex !important; flex-wrap: wrap !important; justify-content: end !important; gap: 8px !important } }
summary { cursor: pointer }
.old { border-color: #f5b83d; color: #f5b83d }
nav { position: absolute; right: 0; bottom: calc(100% + 8px); overflow: auto; max-height: calc(100vh - 120px); border: 1px solid #8e93aa; border-radius: 12px; background: #1c1f26 }
nav a { border: 0; background: none; white-space: nowrap }
[aria-current] { font-weight: bold }
</style><details><summary{{if ne .Shown.N .Latest.N}} class="old"{{end}}>v{{.Shown.N}}{{if ne .Shown.N .Latest.N}} (old){{end}} · {{.Shown.At.Format "1/2"}} ▴</summary><nav>
{{range .Versions}}<a href="/page/{{$.ID}}{{if ne .N $.Latest.N}}/{{.N}}{{end}}" target="_self"{{if eq .N $.Shown.N}} aria-current="page"{{end}}>v{{.N}} · {{.At.Format "1/2 15:04"}}{{if eq .N $.Latest.N}} · latest{{end}}</a>
{{end}}</nav></details>{{end}}<a href="/page/" target="_self">← HTML pages</a></template></yoicks-back>{{if .Script}}
<script>addEventListener('click', (e) => {
  const a = e.composedPath().find((n) => n.localName === 'a'), to = String(a?.href?.baseVal ?? a?.href);
  if (/^https?:/.test(to) && !to.startsWith(location.origin + '/page/')) { e.preventDefault(); open('/page/open?u=' + encodeURIComponent(to.replace(/#token=.*/, '')), '_blank', 'noopener'); }
}, true)</script>{{end}}
`))

// openHTML, /page/open?u=<address>, is where a tap on a link to elsewhere leads from a page whose script runs: the
// allowlist stops the link itself, as the script may have put anything in it. The user sees it first, and opens it here
// (a connect link without its token, which no request line may have).
var openHTML = template.Must(template.New("").Parse(`<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Open a link</title>
<style>:root { color-scheme: light dark } body { max-width: 720px; margin: 0 auto; padding: 16px; font: 16px/1.6 system-ui, sans-serif; overflow-wrap: anywhere } h1 { font-size: 18px }</style>
<h1>Open {{.Host}}?</h1>
<p>The page's script may have written this address, and all of it goes to that site:</p>
<p><a href="{{.}}">{{.}}</a></p>
`))

// letScript lets the script in b, a page, run, and reports whether it does: only in a browser that says it is one the
// allowlist works in (Firefox and Safari don't say, nor does Chrome over http but on localhost). In any other, and for a
// script this overlooks, the page keeps pagePolicy: it is there to read, its script off.
func letScript(w http.ResponseWriter, r *http.Request, b []byte) bool {
	if !allowlisted.MatchString(r.Header.Get("Sec-CH-UA")) || !plainHost.MatchString(r.Host) || !scriptTag.Match(b) {
		return false
	}
	w.Header().Set("Connection-Allowlist", `("`+httpapi.Scheme(r)+`://`+r.Host+`/page/*")`) // for pageBack's links and openHTML
	w.Header().Set("Content-Security-Policy", scriptPolicy)
	return true
}

// pageRoute serves /page/<id> to the cookie the app's GET /api/state gave its browser (httpapi.SetPageCookie), as a link
// carries no token; and /page/, their list.
func (s *server) pageRoute(w http.ResponseWriter, r *http.Request, pathname string) {
	w.Header().Set("Content-Security-Policy", pagePolicy) // a refusal's too
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-DNS-Prefetch-Control", "off") // else Firefox, over http, looks up its links' hosts before a tap
	if pathname == "/page/" {
		w.Header().Set("Content-Security-Policy", listPolicy)
		if httpapi.HasPageCookie(r) {
			s.pageList(w, r)
			return
		}
	}
	if u, err := url.Parse(r.URL.Query().Get("u")); pathname == "/page/open" && err == nil && plainHost.MatchString(u.Host) && httpapi.HasPageCookie(r) {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		openHTML.Execute(w, u)
		return
	}
	if m := pagePath.FindStringSubmatch(pathname); m != nil && httpapi.HasPageCookie(r) {
		for _, d := range s.cfg.Orchestrators {
			pagesMu.Lock()
			p := pageIn(filepath.Join(d.Desk, "pages"), m[1])
			shown := p.Latest()
			if m[2] != "" {
				shown = pageVersion{} // no such version: no file to read
				for _, v := range p.Versions {
					if strconv.Itoa(v.N) == m[2] {
						shown = v
					}
				}
			}
			b, err := os.ReadFile(shown.path)
			pagesMu.Unlock()
			if err == nil {
				w.Header().Set("Content-Type", "text/html; charset=utf-8")
				script := letScript(w, r, b)
				w.Write(b)
				pageBack.Execute(w, struct {
					page
					Shown  pageVersion
					Script bool
				}{p, shown, script})
				return
			}
		}
	}
	http.Error(w, "No such page. It may be deleted or over 30 days old, or this browser isn't signed in to Yoicks: open the app in it, then this link again.", http.StatusNotFound)
}

// pageListHTML is the list, under listPolicy: no script, its style in it. A row is a tick, the row's height, and one link,
// its title's text alone. With Ask, it is the question before the pages in it are deleted. The referrer: with the app's
// no-referrer, a browser says "null" for the Origin of the form's POST.
var pageListHTML = template.Must(template.New("").Parse(`<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="same-origin">
<title>HTML pages</title>
<style>
:root { color-scheme: light dark; --bg: #fff; --line: #d9dbe3; --text: #1c1f26; --dim: #5a5f72; --link: #1f5fd0 }
@media (prefers-color-scheme: dark) { :root { --bg: #111318; --line: #2e3140; --text: #e2e4ea; --dim: #8e93aa; --link: #4f8ef7 } }
body { max-width: 720px; margin: 0 auto; padding: 16px; background: var(--bg); color: var(--text); font: 15px/1.5 system-ui, sans-serif; overflow-wrap: anywhere }
h1 { margin: 0 0 12px; font-size: 18px }
div { display: flex; border-top: 1px solid var(--line) }
label { display: flex; align-items: center; margin-left: -12px; padding: 0 14px 0 12px }
input { width: 22px; height: 22px; margin: 0 }
a { flex: 1; min-width: 0; padding: 12px 0; text-decoration: none }
[href] { color: var(--link) }
small { display: block; color: var(--dim); font-size: 13px }
p:has(button) { display: flex; justify-content: end; gap: 16px; margin: 0; padding: 16px 0 24px; background: var(--bg) }
button, button + a { flex: none; box-sizing: border-box; min-height: 46px; padding: 0 20px; border: 1px solid var(--line); border-radius: 8px; font: inherit; line-height: 44px }
button { border-color: #c92a2a; background: #c92a2a; color: #fff }
.pick { position: sticky; bottom: 0 }
form:not(:has(:checked)) .pick { display: none }
</style>
<h1>{{if .Ask}}Delete {{.Ask}}?{{else}}HTML pages{{end}}</h1>
<form method="post" action="/page/" autocomplete="off">
{{range .Rows}}<div>{{if $.Ask}}<input type="hidden" name="id" value="{{.ID}}">{{else}}<label><input type="checkbox" name="id" value="{{.ID}}" aria-label="Select {{.Title}}"></label>{{end}}<a{{if not $.Ask}} href="/page/{{.ID}}"{{end}}>{{.Title}}<small>{{.Desk}} · {{if gt (len .Versions) 1}}{{len .Versions}} versions, updated{{else}}added{{end}} {{.Latest.At.Format "1/2 15:04"}} · until {{.Until.Format "1/2"}}</small></a></div>
{{else}}<p>No pages. Ask a Desk for one; each stays 30 days from its last update.</p>
{{end}}{{if .Ask}}<p>They go for good, with all their versions, and their links stop working.</p>
<p><button name="sure" value="1">Delete {{.Ask}}</button><a href="/page/">Cancel</a></p>
{{else}}<p class="pick"><button>Delete…</button></p>
{{end}}</form>
`))

// pageList answers with every Desk's pages, the last updated first, but those past their time. A POST is its form's, of
// the pages ticked in it: it answers with these alone, to ask; sent once more from there (sure), it deletes them. Only the
// user does: the page tool can't.
func (s *server) pageList(w http.ResponseWriter, r *http.Request) {
	type row struct {
		page
		Title, Desk string
	}
	post := r.Method == http.MethodPost
	if post && (!fromList(r) || r.ParseForm() != nil) {
		http.Error(w, "Refused: a page is deleted from the list of pages only.", http.StatusForbidden)
		return
	}
	sure := post && r.PostForm.Has("sure")
	var rows []row
	pagesMu.Lock()
	for _, d := range s.cfg.Orchestrators {
		for _, p := range pagesIn(filepath.Join(d.Desk, "pages")) {
			if post && !slices.Contains(r.PostForm["id"], p.ID) { // an id sent names no path: it is looked for among those there
				continue
			}
			if sure { // past its time since it was ticked, too; one that can't go is still in the list
				p.drop(len(p.Versions))
				s.headless[d.Name].pages.Add(1)
			} else if time.Now().Before(p.Until()) {
				rows = append(rows, row{p, titleOf(p.Latest().path), model.FirstNonEmpty(d.Label, d.Name)})
			}
		}
	}
	pagesMu.Unlock()
	if sure {
		s.broadcastState()
	}
	if post && len(rows) == 0 { // deleted, or none ticked
		http.Redirect(w, r, "/page/", http.StatusSeeOther)
		return
	}
	ask := ""
	if post {
		ask = strconv.Itoa(len(rows)) + " page"
		if len(rows) > 1 {
			ask += "s"
		}
	}
	slices.SortFunc(rows, func(a, b row) int { return b.Latest().At.Compare(a.Latest().At) })
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	pageListHTML.Execute(w, struct {
		Ask  string
		Rows []row
	}{ask, rows})
}

// deskPage is a page as the app lists it (times in ms): At is its last update, Versions the latest first.
type deskPage struct {
	ID       string            `json:"id"`
	Title    string            `json:"title"`
	At       int64             `json:"at"`
	Until    int64             `json:"until"`
	Versions []deskPageVersion `json:"versions"`
}

type deskPageVersion struct {
	N  int   `json:"n"`
	At int64 `json:"at"`
}

// pagesRoute is GET /api/orchestrators/:name/pages: that Desk's pages, the last updated first, but those past their time.
// The app reads them again as the State's `pages` moves.
func (s *server) pagesRoute(w http.ResponseWriter, _ *http.Request, m []string) {
	d, ok := s.deskNamed(m[1])
	if !ok {
		httpapi.JSONError(w, http.StatusNotFound, "not_found", "no such orchestrator")
		return
	}
	pages := []deskPage{}
	pagesMu.Lock()
	for _, p := range pagesIn(filepath.Join(d.Desk, "pages")) {
		if time.Now().Before(p.Until()) {
			v := deskPage{p.ID, titleOf(p.Latest().path), p.Latest().At.UnixMilli(), p.Until().UnixMilli(), nil}
			for _, x := range slices.Backward(p.Versions) {
				v.Versions = append(v.Versions, deskPageVersion{x.N, x.At.UnixMilli()})
			}
			pages = append(pages, v)
		}
	}
	pagesMu.Unlock()
	slices.SortFunc(pages, func(a, b deskPage) int { return cmp.Compare(b.At, a.At) })
	httpapi.JSONOK(w, struct {
		Pages []deskPage `json:"pages"`
	}{pages})
}

// pageDeleteRoute is DELETE /api/orchestrators/:name/pages/:id: that page of the Desk's goes, every version (ok too for one
// that isn't there: it went meanwhile). Only the user does it: the page tool can't, and it takes the token, which neither a
// page (its sandbox gives it an origin of its own) nor another site has; the pages' cookie is no good for it.
func (s *server) pageDeleteRoute(w http.ResponseWriter, _ *http.Request, m []string) {
	d, ok := s.deskNamed(m[1])
	if !ok {
		httpapi.JSONError(w, http.StatusNotFound, "not_found", "no such orchestrator")
		return
	}
	dir := filepath.Join(d.Desk, "pages")
	pagesMu.Lock()
	p := pageIn(dir, m[2])
	p.drop(len(p.Versions))
	left := pageIn(dir, m[2])
	pagesMu.Unlock()
	s.headless[d.Name].pages.Add(1)
	s.broadcastState()
	if len(left.Versions) > 0 {
		httpapi.JSONError(w, http.StatusInternalServerError, "failed", "the bridge couldn't delete its file")
		return
	}
	httpapi.JSONOK(w, map[string]bool{"ok": true})
}

// fromList reports whether r, a POST, was sent by a page of the app's own origin, as the list's form is. The cookie alone
// doesn't tell: a browser sends it for a page on another port of this host, or of another machine of the tailnet, too. A
// worker's page never is one, its script neither: its sandbox gives it an origin of its own, "null".
func fromList(r *http.Request) bool {
	return r.Header.Get("Origin") != "" && new(http.CrossOriginProtection).Check(r) == nil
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

// pagesIn is the pages in dir, a Desk's pages/, and no other file there. None when a look at them fails: a page seen in
// part would have its latest version written over, or be deleted, as an older one.
func pagesIn(dir string) (pages []page) {
	files, err := os.ReadDir(dir) // by name: a page's versions together, the oldest first, <id>.html last
	if err != nil {
		return nil
	}
	for _, e := range files {
		m := pageFile.FindStringSubmatch(e.Name())
		if m == nil {
			continue
		}
		info, err := e.Info()
		if err != nil {
			return nil
		}
		if !info.Mode().IsRegular() {
			continue
		}
		if len(pages) == 0 || pages[len(pages)-1].ID != m[1] {
			pages = append(pages, page{ID: m[1]})
		}
		p := &pages[len(pages)-1]
		n, err := strconv.Atoi(m[2])
		if err != nil { // <id>.html
			n = p.Latest().N + 1
		}
		p.Versions = append(p.Versions, pageVersion{n, filepath.Join(dir, e.Name()), info.ModTime()})
	}
	return pages
}

// pageIn is the page id in dir, without versions when there is none. No path is ever made of an id from outside.
func pageIn(dir, id string) page {
	for _, p := range pagesIn(dir) {
		if p.ID == id {
			return p
		}
	}
	return page{}
}

// ownPages tells a Desk its pages, by which it finds the one to update once it has forgotten its id.
func (r *headlessRunner) ownPages() string {
	text := ""
	for _, p := range pagesIn(filepath.Join(r.def.Desk, "pages")) {
		if time.Now().Before(p.Until()) {
			text += "\n" + p.ID + " " + p.Latest().At.Format("2006-01-02 15:04") + " " + titleOf(p.Latest().path)
		}
	}
	return "your pages (id, last updated, title):" + model.FirstNonEmpty(text, " none")
}

// publish copies file, the HTML page the agent name (of the Desk's account) made, into the Desk: its path in the app.
// With update, the id (or that path) of a page of this Desk's, it is that page's new version, at the same path. The
// Desk's pages past their time go, and the versions over keptVersions.
func (r *headlessRunner) publish(name, file, update string) (string, error) {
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
	b, err := readPage(file, checkout, os.TempDir())
	if err != nil {
		return "", err
	}
	pagesMu.Lock()
	defer pagesMu.Unlock()
	id, dir := newBearer(), filepath.Join(r.def.Desk, "pages")
	if update != "" {
		p := pageIn(dir, strings.TrimPrefix(update, "/page/"))
		if !time.Now().Before(p.Until()) {
			return "", fmt.Errorf("refused: you have no page %s (each goes 30 days after its last update, or as the user deletes it); %s", update, r.ownPages())
		}
		id = p.ID
		if err := os.Rename(p.Latest().path, filepath.Join(dir, fmt.Sprintf("%s.%06d.html", id, p.Latest().N))); err != nil {
			return "", err
		}
	}
	if err := fsx.WriteIn(filepath.Join(dir, id+".html"), b); err != nil {
		return "", err
	}
	for _, p := range pagesIn(dir) {
		if !time.Now().Before(p.Until()) {
			p.drop(len(p.Versions))
		} else {
			p.drop(max(0, len(p.Versions)-keptVersions))
		}
	}
	r.pages.Add(1)
	r.onChange()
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
			return nil, errors.New("refused: it has a <link>, an <iframe> or a <script src>: have it made without them (styles in a <style>, a script's text in its <script>, a chart as inline SVG)")
		case scriptTag.Match(b) && playerTag.Match(b):
			return nil, errors.New("refused: it has a <script> beside a <video> or <audio>, which wouldn't play then: have it made with one or the other")
		case len(mediaFile.FindAllIndex(b, -1)) != len(mediaTag.FindAllIndex(b, -1)):
			return nil, errors.New("refused: a <video>, <audio> or <source> in it isn't an mp4, webm, ogg, mp3 or wav file written as src=\"data:video/mp4;base64,…\" (or audio/mpeg, audio/wav…; the base64 on one line; a playlist isn't one)")
		}
		return b, nil
	}
	return nil, fmt.Errorf("refused: %s is neither in the worker's checkout nor in %s", path, os.TempDir())
}
