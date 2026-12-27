package app

import (
	"context"
	"io"
	"maps"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/modelcontextprotocol/go-sdk/mcp"
	"github.com/y011d4/herdr-yoicks/internal/desk"
	"github.com/y011d4/herdr-yoicks/tools/fakeherdr"
)

const aPage = "<!doctype html><title>x</title>"

// What isn't a page of one of the dirs is refused, saying why.
func TestReadPage(t *testing.T) {
	root, other := t.TempDir(), t.TempDir()
	put := func(dir, name, text string) string {
		p := filepath.Join(dir, name)
		if err := os.WriteFile(p, []byte(text), 0o600); err != nil {
			t.Fatal(err)
		}
		return p
	}
	secret := put(other, "s.html", aPage)
	os.Symlink(secret, filepath.Join(root, "link.html"))
	os.Symlink(other, filepath.Join(root, "dir"))
	if err := syscall.Mkfifo(filepath.Join(root, "pipe.html"), 0o600); err != nil {
		t.Fatal(err)
	}
	for _, c := range []struct{ path, why string }{
		{put(root, "ok.html", "\n<!DOCTYPE html><p>&lt;script&gt;"), ""},
		{put(root, "max.html", aPage+strings.Repeat("a", maxPageBytes-len(aPage))), ""},
		{put(root, "over.html", aPage+strings.Repeat("a", maxPageBytes-len(aPage)+1)), "over 10 MB"},
		{secret, "neither in"},
		{root + "/../" + filepath.Base(other) + "/s.html", "neither in"},
		{"ok.html", "neither in"},
		{filepath.Join(root, "link.html"), "escapes"},
		{filepath.Join(root, "dir", "s.html"), "escapes"},
		{filepath.Join(root, "none.html"), "no such file"},
		{filepath.Join(root, "pipe.html"), "not a regular file"},
		{root, "not a regular file"},
		{put(root, "key.html", "-----BEGIN OPENSSH PRIVATE KEY-----"), "not an HTML page"},
		{put(root, "env.html", `{"SECRET":"<html>"}`), "not an HTML page"},
		{put(root, "js.html", aPage+"<SCRIPT>1</SCRIPT>"), "<script>"},
		{put(root, "prerender.html", aPage+`<link rel=prerender href="https://a.example">`), "<link>"},
		{put(root, "srcdoc.html", aPage+`<iframe srcdoc="&#60;link rel=prerender href='https://a.example'>">`), "<iframe>"},
	} {
		page, err := readPage(c.path, "", root)
		if c.why == "" && (err != nil || len(page) == 0) || c.why != "" && (err == nil || page != nil || !strings.Contains(err.Error(), c.why)) {
			t.Errorf("%s: %d bytes, %v; want %q", c.path, len(page), err, c.why)
		}
	}
}

// A page's video or sound plays from the file alone (data:), and nothing else is let in: no script, no way out of the sandbox.
func TestPagePolicy(t *testing.T) {
	got := map[string]string{}
	for d := range strings.SplitSeq(pagePolicy, "; ") {
		k, v, _ := strings.Cut(d, " ")
		got[k] = v
	}
	if want := map[string]string{
		"sandbox": "allow-popups allow-popups-to-escape-sandbox", "default-src": "'none'", "style-src": "'unsafe-inline'",
		"img-src": "data:", "media-src": "data:", "font-src": "data:",
		"base-uri": "'none'", "form-action": "'none'", "frame-ancestors": "'none'",
	}; !maps.Equal(got, want) {
		t.Errorf("%v, want %v", got, want)
	}
}

// pageTool calls the page tool as b's Desk does: its answer, and whether it is an error.
func pageTool(t *testing.T, b *hlBridge) func(args map[string]any) (string, bool) {
	t.Helper()
	h := b.srv.headless["h1"]
	cs, err := mcpClient(t, h.mcpURL, bearer(h))
	if err != nil {
		t.Fatal(err)
	}
	return func(args map[string]any) (string, bool) {
		t.Helper()
		res, err := cs.CallTool(context.Background(), &mcp.CallToolParams{Name: "page", Arguments: args})
		if err != nil {
			t.Fatal(err)
		}
		return res.Content[0].(*mcp.TextContent).Text, res.IsError
	}
}

// pageCookie is the cookie of a browser signed in to b's app.
func pageCookie(t *testing.T, b *testBridge) string {
	t.Helper()
	_, _, hd := b.do(t, "GET", "/api/state", b.token, nil)
	cookie, _, _ := strings.Cut(hd.Get("Set-Cookie"), ";")
	return cookie
}

// A Desk's page tool copies a page of an agent of its account, from the agent's checkout or the temp dir, and only the
// browser the app is signed in on gets it, sandboxed.
func TestPage(t *testing.T) {
	needsAccounts(t)
	tmp, outside := t.TempDir(), t.TempDir()
	b, _ := workerBridge(t, "idle", nil) // w1's cwd is b.home
	t.Setenv("TMPDIR", tmp)
	stranger := exec.Command("sleep", "60") // of another account: another HOME's
	stranger.Env = []string{"HOME=" + outside}
	if err := fakeherdr.StartAgent(stranger); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { stranger.Process.Kill(); stranger.Wait() })
	b.world.Add(fakeherdr.Pane{ID: "w2p", Tab: "t8", Workspace: "w1", Agent: "claude", Status: "idle", Name: "w2", Cwd: b.home, Pid: stranger.Process.Pid})
	h := b.srv.headless["h1"]
	tool := pageTool(t, b)
	call := func(name, path string) (string, bool) { return tool(map[string]any{"name": name, "path": path}) }
	inHome, inTmp, elsewhere := filepath.Join(b.home, "r.html"), filepath.Join(tmp, "r.html"), filepath.Join(outside, "r.html")
	for _, p := range []string{inHome, inTmp, elsewhere} {
		os.WriteFile(p, []byte(aPage), 0o600)
	}
	pages := filepath.Join(h.def.Desk, "pages")
	refused := func(name, path, why string) {
		t.Helper()
		if text, isErr := call(name, path); !isErr || !strings.Contains(text, why) {
			t.Errorf("%s %s: %v %s, want %q", name, path, isErr, text, why)
		}
		if made, _ := os.ReadDir(pages); len(made) != 0 {
			t.Errorf("%s %s: made %v", name, path, made)
		}
	}
	refused("w1", inHome, "neither in") // its cwd is in no checkout
	refused("w1", elsewhere, "neither in")
	refused("w2", inTmp, "not an agent of this Claude account")
	refused("nobody", inTmp, "nobody")
	if out, err := exec.Command("git", "init", "-q", b.home).CombinedOutput(); err != nil {
		t.Fatalf("git init: %s", out)
	}
	link := func(path string) string {
		t.Helper()
		text, isErr := call("w1", path)
		m := regexp.MustCompile(`\]\((/page/[0-9a-f]{32})\)`).FindStringSubmatch(text)
		if isErr || m == nil {
			t.Fatalf("%s: %s", path, text)
		}
		return m[1]
	}
	file := func(link string) string { return filepath.Join(pages, filepath.Base(link)+".html") }
	first, second := link(inHome), link(inTmp)
	if st, err := os.Stat(file(first)); err != nil || st.Mode().Perm() != 0o600 || first == second {
		t.Errorf("%s: %v %v", first, st, err)
	}
	os.WriteFile(inTmp, []byte("changed since"), 0o600) // the page stays as it was checked

	// the cookie comes with the State, for the token only
	if _, _, hd := b.do(t, "GET", "/api/state", "wrong", nil); hd.Get("Set-Cookie") != "" {
		t.Errorf("a cookie without the token: %s", hd.Get("Set-Cookie"))
	}
	_, _, hd := b.do(t, "GET", "/api/state", b.token, nil)
	cookie, attrs, _ := strings.Cut(hd.Get("Set-Cookie"), "; ")
	if attrs != "Path=/page/; HttpOnly; SameSite=Lax" || strings.Contains(cookie, b.token) {
		t.Errorf("cookie %s", attrs)
	}
	for _, c := range []struct {
		what, path, cookie, token string
		status                    int
	}{
		{"signed in", second, cookie, "", 200},
		{"no cookie", second, "", "", 404},
		{"the token alone", second, "", b.token, 404},
		{"the token as the cookie", second, "yoicks_page=" + b.token, "", 404},
		{"another cookie", second, "yoicks_page=" + strings.Repeat("0", 64), "", 404},
		{"an empty cookie", second, "yoicks_page=", "", 404},
		{"no such page", "/page/" + strings.Repeat("0", 32), cookie, "", 404},
		{"a path", "/page/..%2f..%2fdesk.json", cookie, "", 404},
		{"the cookie on the API", "/api/state", cookie, "", 401},
	} {
		req, _ := http.NewRequest("GET", b.http.URL+c.path, nil)
		req.Header.Set("Cookie", c.cookie)
		if c.token != "" {
			req.Header.Set("Authorization", "Bearer "+c.token)
		}
		res, err := http.DefaultClient.Do(req) // its security headers: headerCheck's
		if err != nil {
			t.Fatal(err)
		}
		body, _ := io.ReadAll(res.Body)
		res.Body.Close()
		// the page as it is, its doctype first, then the way back to the list
		added, isPage := strings.CutPrefix(string(body), aPage)
		if res.StatusCode != c.status || isPage != (c.status == 200) || strings.Contains(added, `</style><a href="/page/" target="_self">← HTML pages</a>`) != isPage { // no versions beside it: it has one
			t.Errorf("%s: %d %s", c.what, res.StatusCode, body)
		}
		if hd := res.Header; c.status != 401 && (hd.Get("Cache-Control") != "no-store" || hd.Get("X-DNS-Prefetch-Control") != "off") {
			t.Errorf("%s: %v", c.what, hd)
		}
	}
	if b, err := os.ReadFile(file(second)); string(b) != aPage {
		t.Errorf("the file itself: %s %v", b, err)
	}

	// those over 30 days old go with the next one
	os.WriteFile(file("notes"), nil, 0o600) // not a page: it stays
	for l, age := range map[string]time.Duration{first: pageKept + time.Hour, second: pageKept - time.Hour, "notes": 2 * pageKept} {
		os.Chtimes(file(l), time.Time{}, time.Now().Add(-age))
	}
	third := link(inHome)
	for l, there := range map[string]bool{first: false, second: true, third: true, "notes": true} {
		if _, err := os.Stat(file(l)); (err == nil) != there {
			t.Errorf("%s: %v, want it there: %v", l, err, there)
		}
	}
}

// The page tool's update makes a page's next version, at the same link, with the ones before at theirs; only of a page of
// this Desk's own, one from before there were versions too.
func TestPageVersions(t *testing.T) {
	needsAccounts(t)
	tmp := t.TempDir()
	b, _ := workerBridge(t, "idle", nil)
	t.Setenv("TMPDIR", tmp)
	tool, cookie := pageTool(t, b), pageCookie(t, b.testBridge)
	pages := filepath.Join(b.srv.headless["h1"].def.Desk, "pages")
	text := func(v string) string { return "<!doctype html><title>" + v + "</title>" }
	start := time.Now()
	call := func(v, update string) (string, bool) {
		t.Helper()
		file := filepath.Join(tmp, "r.html")
		os.WriteFile(file, []byte(text(v)), 0o600)
		return tool(map[string]any{"name": "w1", "path": file, "update": update})
	}
	get := func(path string) (int, string) { // its security headers, pagePolicy's CSP: headerCheck's
		t.Helper()
		req, _ := http.NewRequest("GET", b.http.URL+path, nil)
		req.Header.Set("Cookie", cookie)
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		body, _ := io.ReadAll(res.Body)
		return res.StatusCode, string(body)
	}
	names := func(dir string) (out []string) {
		files, _ := os.ReadDir(dir)
		for _, f := range files {
			out = append(out, f.Name())
		}
		return out
	}
	put := func(dir, name, v string, age time.Duration) {
		t.Helper()
		os.MkdirAll(dir, 0o700)
		p := filepath.Join(dir, name+".html")
		if err := os.WriteFile(p, []byte(text(v)), 0o600); err != nil {
			t.Fatal(err)
		}
		os.Chtimes(p, time.Time{}, start.Add(-age))
	}
	id := func(c string) string { return strings.Repeat(c, 32) }

	put(pages, id("a"), "one", 29*24*time.Hour) // as before there were versions
	link := "/page/" + id("a")
	if code, body := get(link); code != 200 || !strings.HasPrefix(body, text("one")) || strings.Contains(body, "<details") {
		t.Errorf("one version: %d %s", code, body)
	}
	was := start.Add(-29 * 24 * time.Hour).Format("1/2")
	for i, update := range []string{id("a"), link} { // by its id or its link
		if out, isErr := call([]string{"two", "three"}[i], update); isErr || !strings.Contains(out, "]("+link+")") {
			t.Fatalf("update: %s", out)
		}
	}
	for path, want := range map[string][]string{
		link:        {text("three"), "<summary>v3 · ", `/2" target="_self">v2 · `, `<a href="` + link + `" target="_self" aria-current="page">v3 · `},
		link + "/1": {text("one"), `<summary class="old">v1 (old) · ` + was + " ▴<", `<a href="` + link + `" target="_self">v3 · `, ` · latest</a>`},
		link + "/2": {text("two"), `<summary class="old">v2 (old) · `},
	} {
		code, body := get(path)
		if code != 200 || !strings.HasPrefix(body, want[0]) {
			t.Errorf("%s: %d %s", path, code, body)
		}
		for _, w := range want {
			if !strings.Contains(body, w) {
				t.Errorf("%s: no %s in %s", path, w, body)
			}
		}
	}
	for _, path := range []string{link + "/4", link + "/0", link + "/01", link + "/", link + "/../x", "/page/" + id("0") + "/1"} {
		if code, _ := get(path); code != 404 {
			t.Errorf("%s: %d", path, code)
		}
	}

	// refused, saying why, and nothing changed
	other := filepath.Join(filepath.Dir(filepath.Dir(pages)), "h2", "pages")
	put(other, id("b"), "h2's", time.Hour)
	put(pages, id("c"), "expired", pageKept+time.Hour)
	put(pages, id("c")+".000001", "expired", 2*pageKept)
	before := names(pages)
	for _, update := range []string{id("b"), id("c"), id("0"), "../../h2/pages/" + id("b"), "x"} {
		if out, isErr := call("new", update); !isErr || !strings.Contains(out, "you have no page "+update) || !strings.Contains(out, id("a")) || strings.Contains(out, "expired") {
			t.Errorf("update %s: %v %s", update, isErr, out)
		}
	}
	if out, isErr := call("<script>1</script>", id("a")); !isErr || !strings.Contains(out, "<script>") {
		t.Errorf("an update with a script: %v %s", isErr, out)
	}
	if after := names(pages); !slices.Equal(before, after) || !slices.Equal(names(other), []string{id("b") + ".html"}) {
		t.Errorf("a refused update changed the pages: %v, then %v", before, after)
	}

	// a Desk that forgot the id asks for its pages
	if out, isErr := tool(map[string]any{}); isErr || !regexp.MustCompile(`\n`+id("a")+` \d{4}-\d\d-\d\d \d\d:\d\d three$`).MatchString(out) || strings.Contains(out, id("c")) {
		t.Errorf("its pages: %v %s", isErr, out)
	}

	// an update cut short between its two steps: the page is as it was, and the next one goes on from there
	put(pages, id("e")+".000001", "cut", time.Hour)
	if code, body := get("/page/" + id("e")); code != 200 || !strings.HasPrefix(body, text("cut")) || strings.Contains(body, "<details") {
		t.Errorf("a page without its latest file: %d %s", code, body)
	}
	if out, isErr := call("next", id("e")); isErr {
		t.Error(out)
	}
	if _, body := get("/page/" + id("e")); !strings.HasPrefix(body, text("next")) || !strings.Contains(body, "<summary>v2 · ") {
		t.Errorf("updated after that: %s", body)
	}
	os.Remove(filepath.Join(pages, id("e")+".000001.html"))
	os.Remove(filepath.Join(pages, id("e")+".html"))

	// one the user deleted is no page to update
	put(pages, id("d"), "deleted", time.Hour)
	req, _ := http.NewRequest("POST", b.http.URL+"/page/", strings.NewReader("sure=1&id="+id("d")))
	for k, v := range map[string]string{"Content-Type": "application/x-www-form-urlencoded", "Cookie": cookie, "Origin": b.http.URL} {
		req.Header.Set(k, v)
	}
	if res, err := http.DefaultClient.Do(req); err != nil || res.StatusCode != 200 { // the list, by its redirect
		t.Errorf("delete: %v %v", res, err)
	} else {
		res.Body.Close()
	}
	if out, isErr := call("new", id("d")); !isErr || !strings.Contains(out, "you have no page") {
		t.Errorf("an update of a deleted page: %v %s", isErr, out)
	}
	if code, body := get("/page/" + id("d")); code != 404 || !strings.Contains(body, "No such page") {
		t.Errorf("a deleted page: %d %s", code, body)
	}

	// the oldest go over keptVersions, their numbers kept; an expired page goes with all its versions
	for i := 4; i <= keptVersions+2; i++ {
		if out, isErr := call("v"+strconv.Itoa(i), id("a")); isErr {
			t.Fatal(out)
		}
	}
	left := names(pages)
	if len(left) != keptVersions || left[0] != id("a")+".000003.html" || left[keptVersions-1] != id("a")+".html" {
		t.Errorf("left: %v", left)
	}
	if code, _ := get(link + "/2"); code != 404 {
		t.Errorf("a version over the limit: %d", code)
	}
	if code, body := get(link); code != 200 || !strings.Contains(body, "<summary>v12 · ") {
		t.Errorf("the latest: %d %s", code, body)
	}
}

// /page/ lists every Desk's pages, the newest first, to the browser the app is signed in on; what a page's title says is
// text in it.
func TestPageList(t *testing.T) {
	dir := t.TempDir()
	defs := []desk.OrchestratorDef{desk.OrchestratorDef{Name: "personal"}.In(dir), desk.OrchestratorDef{Name: "work", Label: "Work <1>"}.In(dir)}
	b := startBridge(t, desk.Config{StateDir: dir, DataDir: dir, Orchestrators: defs}, nil, nil)
	get := func(cookie string) (int, string) {
		t.Helper()
		req, _ := http.NewRequest("GET", b.http.URL+"/page/", nil)
		req.Header.Set("Cookie", cookie)
		res, err := http.DefaultClient.Do(req) // its security headers, listPolicy's CSP: headerCheck's
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		body, _ := io.ReadAll(res.Body)
		if hd := res.Header; hd.Get("Cache-Control") != "no-store" || hd.Get("X-DNS-Prefetch-Control") != "off" {
			t.Errorf("%v", hd)
		}
		return res.StatusCode, string(body)
	}
	cookie := pageCookie(t, b)
	if code, body := get(cookie); code != 200 || !strings.Contains(body, "No pages.") || strings.Contains(body, "<a ") {
		t.Errorf("no page yet: %d %s", code, body)
	}

	now := time.Now()
	put := func(d int, name, text string, age time.Duration) {
		p := filepath.Join(defs[d].Desk, "pages", name+".html")
		os.MkdirAll(filepath.Dir(p), 0o700)
		os.WriteFile(p, []byte(text), 0o600)
		os.Chtimes(p, time.Time{}, now.Add(-age))
	}
	id := func(c string) string { return strings.Repeat(c, 32) }
	put(0, id("1"), "<!doctype html><title>oldest</title>", pageKept-time.Hour)
	put(0, id("2"), "<!doctype html><TITLE lang=en>\n a &lt;script&gt;1&lt;/script&gt;\n <b>b</b> </TITLE>", time.Hour)
	put(1, id("3"), "<!doctype html><title>"+strings.Repeat("あ", 500)+"</title>", 2*time.Hour)
	put(1, id("4"), "<!doctype html><title> </title>", time.Minute)
	put(1, id("5"), "<!doctype html><style>"+strings.Repeat(" ", titleWithin)+"</style><title>too far</title>", 3*time.Hour)
	put(1, id("6"), "<!doctype html><title>expired</title>", pageKept+time.Hour)
	put(1, "notes", "<!doctype html><title>not a page</title>", 0)
	os.WriteFile(filepath.Join(defs[1].Desk, "pages", id("7")), []byte(aPage), 0o600) // no .html: not one either
	row := func(c, title, desk string, age time.Duration) string {
		at := now.Add(-age)
		return `<div><label><input type="checkbox" name="id" value="` + id(c) + `" aria-label="Select ` + title + `"></label><a href="/page/` + id(c) + `">` + title + "<small>" + desk + " · added " + at.Format("1/2 15:04") + " · until " + at.Add(pageKept).Format("1/2") + "</small></a></div>\n"
	}
	// one updated since: one row, by its last update and its latest title
	put(0, id("8")+".000001", "<!doctype html><title>before</title>", pageKept+time.Hour)
	put(0, id("8")+".000002", "<!doctype html><title>before</title>", time.Second)
	put(0, id("8"), "<!doctype html><title>since</title>", 90*time.Minute)
	code, body := get(cookie)
	want := row("4", "Untitled page", "Work &lt;1&gt;", time.Minute) +
		row("2", "a &lt;script&gt;1&lt;/script&gt; &lt;b&gt;b&lt;/b&gt;", "personal", time.Hour) +
		strings.Replace(row("8", "since", "personal", 90*time.Minute), "added", "3 versions, updated", 1) +
		row("3", strings.Repeat("あ", maxTitle)+"…", "Work &lt;1&gt;", 2*time.Hour) +
		row("5", "Untitled page", "Work &lt;1&gt;", 3*time.Hour) +
		row("1", "oldest", "personal", pageKept-time.Hour)
	_, rows, _ := strings.Cut(body, "<form method=\"post\" action=\"/page/\" autocomplete=\"off\">\n")
	if rows, _, _ := strings.Cut(rows, "<p"); code != 200 || rows != want {
		t.Errorf("%d\n%s\nwant\n%s", code, rows, want)
	}
	for _, c := range []string{"", "yoicks_page=" + b.token} {
		if code, body := get(c); code != 404 || strings.Contains(body, "oldest") {
			t.Errorf("cookie %q: %d %s", c, code, body)
		}
	}
}

// The list's form deletes the pages ticked in it, every version, once asked and sure; and nothing else does: no GET, no
// request of another origin (a worker's page is one, "null"), none without the cookie, no id that isn't a page's.
func TestPageDelete(t *testing.T) {
	dir := t.TempDir()
	defs := []desk.OrchestratorDef{desk.OrchestratorDef{Name: "personal"}.In(dir), desk.OrchestratorDef{Name: "work"}.In(dir)}
	b := startBridge(t, desk.Config{StateDir: dir, DataDir: dir, Orchestrators: defs}, nil, nil)
	cookie, id := pageCookie(t, b), func(c string) string { return strings.Repeat(c, 32) }
	files := func() (out []string) {
		for _, d := range defs {
			made, _ := filepath.Glob(filepath.Join(d.Desk, "pages", "*"))
			for _, p := range made {
				out = append(out, strings.TrimSuffix(filepath.Base(p), ".html"))
			}
		}
		return out
	}
	for d, names := range [][]string{{id("1"), id("2") + ".000001", id("2") + ".000002", id("2"), "notes"}, {id("3"), id("4")}} {
		pages := filepath.Join(defs[d].Desk, "pages")
		os.MkdirAll(pages, 0o700)
		for _, n := range names {
			os.WriteFile(filepath.Join(pages, n+".html"), []byte("<!doctype html><title>the "+n[:1]+" &amp; so on</title>"), 0o600)
		}
	}
	all := files()
	client := &http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	send := func(method, query, body string, headers ...string) (int, string) {
		t.Helper()
		req, _ := http.NewRequest(method, b.http.URL+"/page/"+query, strings.NewReader(body))
		req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
		req.Header.Set("Cookie", cookie)
		for i := 0; i < len(headers); i += 2 {
			req.Header.Set(headers[i], headers[i+1])
		}
		res, err := client.Do(req) // its security headers: headerCheck's
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		out, _ := io.ReadAll(res.Body)
		return res.StatusCode, string(out)
	}
	own := []string{"Origin", b.http.URL, "Sec-Fetch-Site", "same-origin"}
	sure := "id=" + id("1") + "&id=" + id("2") + "&id=" + id("3") + "&sure=1"

	for _, c := range []struct {
		what, method, query, body string
		headers                   []string
		status                    int
	}{
		{"a GET", "GET", "?" + sure, "", own, 200},
		{"a GET with a body", "GET", "", sure, own, 200},
		{"another method", "DELETE", "?" + sure, sure, own, 200},
		{"the ids in the address", "POST", "?" + sure, "", own, 303},
		{"a worker's page, were scripts to run in it", "POST", "", sure, []string{"Origin", "null", "Sec-Fetch-Site", "cross-site"}, 403},
		{"the same, over plain http", "POST", "", sure, []string{"Origin", "null"}, 403},
		{"another site", "POST", "", sure, []string{"Origin", "https://a.example", "Sec-Fetch-Site", "cross-site"}, 403},
		{"another port or tailnet machine", "POST", "", sure, []string{"Origin", "http://127.0.0.1:1", "Sec-Fetch-Site", "same-site"}, 403},
		{"the same, over plain http", "POST", "", sure, []string{"Origin", "http://127.0.0.1:1"}, 403},
		{"no origin told", "POST", "", sure, nil, 403},
		{"another cookie", "POST", "", sure, append([]string{"Cookie", "yoicks_page=" + b.token}, own...), 404},
		{"the token alone", "POST", "", sure, append([]string{"Cookie", "", "Authorization", "Bearer " + b.token}, own...), 404},
		{"no page's id", "POST", "", "id=notes&id=../pages/" + id("1") + "&id=" + id("2") + ".000001&id=" + id("0") + "&id=&id=*&sure=1", own, 303},
		{"none ticked", "POST", "", "", own, 303},
		{"not sure yet", "POST", "", strings.TrimSuffix(sure, "&sure=1"), own, 200},
	} {
		if code, body := send(c.method, c.query, c.body, c.headers...); code != c.status {
			t.Errorf("%s: %d %s", c.what, code, body)
		}
		if left := files(); !slices.Equal(left, all) {
			t.Fatalf("%s deleted: %v left", c.what, left)
		}
	}

	// it asks, with the count and each title
	_, body := send("POST", "", "id="+id("2")+"&id="+id("3"), own...)
	// the meta: without it a browser sends the form with "Origin: null" (seen in Chrome 159), refused
	for _, w := range []string{"<h1>Delete 2 pages?</h1>", `<meta name="referrer" content="same-origin">`, `<input type="hidden" name="id" value="` + id("2") + `"><a>the 2 &amp; so on<small>personal · 3 versions`, `value="` + id("3") + `"><a>the 3 &amp; so on`, `name="sure" value="1">Delete 2 pages</button><a href="/page/">Cancel</a>`} {
		if !strings.Contains(body, w) {
			t.Errorf("no %s in %s", w, body)
		}
	}
	if strings.Contains(body, id("1")) || strings.Contains(body, id("4")) {
		t.Errorf("it asks about one not ticked: %s", body)
	}
	if _, body := send("POST", "", "id="+id("1"), own...); !strings.Contains(body, "Delete 1 page?") {
		t.Errorf("one page: %s", body)
	}
	if code, body := send("POST", "", sure, "Origin", b.http.URL); code != 303 { // over plain http: no Sec-Fetch-Site
		t.Errorf("sure: %d %s", code, body)
	}
	if left := files(); !slices.Equal(left, []string{"notes", id("4")}) {
		t.Errorf("left: %v", left)
	}

	// one whose time ran out while it asked goes too; one with a version that can't go stays, its latest as it was
	pages := filepath.Join(defs[1].Desk, "pages")
	os.Chtimes(filepath.Join(pages, id("4")+".html"), time.Time{}, time.Now().Add(-pageKept-time.Hour))
	os.WriteFile(filepath.Join(pages, id("5")+".000001.html"), []byte(aPage), 0o600)
	os.WriteFile(filepath.Join(pages, id("5")+".html"), []byte(aPage), 0o600)
	if os.Geteuid() != 0 { // root deletes there all the same
		os.Chmod(pages, 0o500)
		send("POST", "", "sure=1&id="+id("5"), own...)
		os.Chmod(pages, 0o700)
		if left := files(); !slices.Equal(left, []string{"notes", id("4"), id("5") + ".000001", id("5")}) {
			t.Errorf("one that can't go: %v left", left)
		}
	}
	send("POST", "", "sure=1&id="+id("4")+"&id="+id("5"), own...)
	if left := files(); !slices.Equal(left, []string{"notes"}) {
		t.Errorf("left: %v", left)
	}
}
