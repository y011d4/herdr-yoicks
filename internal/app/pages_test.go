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
	cs, err := mcpClient(t, h.mcpURL, bearer(h))
	if err != nil {
		t.Fatal(err)
	}
	call := func(name, path string) (string, bool) {
		t.Helper()
		res, err := cs.CallTool(context.Background(), &mcp.CallToolParams{Name: "page", Arguments: map[string]any{"name": name, "path": path}})
		if err != nil {
			t.Fatal(err)
		}
		return res.Content[0].(*mcp.TextContent).Text, res.IsError
	}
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
		if res.StatusCode != c.status || isPage != (c.status == 200) || strings.Contains(added, `<a href="/page/" target="_self">← HTML pages</a>`) != isPage {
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
		res, err := http.DefaultClient.Do(req) // its security headers, pagePolicy's CSP: headerCheck's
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
	_, _, hd := b.do(t, "GET", "/api/state", b.token, nil)
	cookie, _, _ := strings.Cut(hd.Get("Set-Cookie"), ";")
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
	code, body := get(cookie)
	row := func(c, title, desk string, age time.Duration) string {
		at := now.Add(-age)
		return `<a href="/page/` + id(c) + `">` + title + "<small>" + desk + " · added " + at.Format("1/2 15:04") + " · until " + at.Add(pageKept).Format("1/2") + "</small></a>\n"
	}
	want := row("4", "Untitled page", "Work &lt;1&gt;", time.Minute) +
		row("2", "a &lt;script&gt;1&lt;/script&gt; &lt;b&gt;b&lt;/b&gt;", "personal", time.Hour) +
		row("3", strings.Repeat("あ", maxTitle)+"…", "Work &lt;1&gt;", 2*time.Hour) +
		row("5", "Untitled page", "Work &lt;1&gt;", 3*time.Hour) +
		row("1", "oldest", "personal", pageKept-time.Hour)
	if _, rows, _ := strings.Cut(body, "</h1>\n"); code != 200 || rows != want {
		t.Errorf("%d\n%s\nwant\n%s", code, rows, want)
	}
	for _, c := range []string{"", "yoicks_page=" + b.token} {
		if code, body := get(c); code != 404 || strings.Contains(body, "oldest") {
			t.Errorf("cookie %q: %d %s", c, code, body)
		}
	}
}
