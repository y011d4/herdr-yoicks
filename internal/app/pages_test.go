package app

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"io"
	"maps"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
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
		{put(root, "js.html", aPage+"<SCRIPT>for (let i = 0; i<links.length; i++);</SCRIPT>"), ""},
		{put(root, "lib.html", aPage+"<script\n defer src=https://a.example/x.js></script>"), "<script src>"},
		{put(root, "prerender.html", aPage+`<link rel=prerender href="https://a.example">`), "<link>"},
		{put(root, "srcdoc.html", aPage+`<iframe srcdoc="&#60;link rel=prerender href='https://a.example'>">`), "<iframe>"},
	} {
		page, err := readPage(c.path, "", root)
		if c.why == "" && (err != nil || len(page) == 0) || c.why != "" && (err == nil || page != nil || !strings.Contains(err.Error(), c.why)) {
			t.Errorf("%s: %d bytes, %v; want %q", c.path, len(page), err, c.why)
		}
	}
}

// A video or a sound in a page is a whole file in it, in one plain way to write it; a playlist, which names others, is
// refused however it is written, and so is either beside a script, which could make one later.
func TestPageMedia(t *testing.T) {
	file := filepath.Join(t.TempDir(), "p.html")
	data := func(mime, head string) string {
		return "data:" + mime + ";base64," + base64.StdEncoding.EncodeToString([]byte(head+strings.Repeat("\x00\xff ", 300)))
	}
	mp4, list := data("video/mp4", "\x00\x00\x00\x20ftypisom"), "#EXTM3U\n#EXTINF:1,\nhttps://a.example/1.ts\n"
	for tag, ok := range map[string]bool{
		`<video controls muted playsinline width=300 height="9" poster="data:image/jpeg;base64,/9j/" src="` + mp4 + `"></video>`: true,
		`<VIDEO style='width: 100%' controls><source type="video/mp4" src="` + mp4 + `"></VIDEO>`:                                true,
		`<video src="` + data("video/webm", "\x1a\x45\xdf\xa3") + `" />`:                                                         true,
		`<audio src="` + data("audio/mpeg", "ID3\x04") + `">`:                                                                    true,
		`<audio src="` + data("audio/mpeg", "\xff\xfb\x90") + `">`:                                                               true,
		`<audio src="` + data("audio/wav", "RIFF") + `">`:                                                                        true,
		`<audio src="` + data("audio/ogg", "OggS") + `">`:                                                                        true,
		`<picture><source srcset="data:image/webp;base64,AAAA" media="print"><img src="data:,"></picture><p>&lt;video src=x>`:    true,
		`<video src="` + data("application/vnd.apple.mpegurl", list) + `">`:                                                      false,
		`<audio src="` + data("audio/mpegurl", list) + `">`:                                                                      false,
		`<video src="` + data("video/mp4", list) + `">`:                                                                          false, // by its first bytes
		`<audio src="` + data("audio/mpeg", "\xff\xfe#\x00E\x00") + `">`:                                                         false, // a playlist in UTF-16
		`<video src="` + data("video/mp4", "\n"+list) + `">`:                                                                     false,
		`<video src="data:video/mp4,%23EXTM3U">`:                                                                                 false,
		`<video src="https://a.example/1.mp4">`:                                                                                  false,
		`<video src="&#100;ata:audio/mpegurl;base64,I0VYVE0zVQ==">`:                                                              false,
		`<video src=data:audio/mpegurl;base64,I0VYVE0zVQ==>`:                                                                     false,
		`<video src='` + mp4 + `'>`:                                                                                              false,
		`<video/src="` + mp4 + `">`:                                                                                              false,
		`<video title=">" src="x">`:                                                                                              false,
		`<video a" src="x">`:                                                                                                     false,
		`<video title="a"src="x">`:                                                                                               false,
		`<video src="` + mp4 + `"><source src="x">`:                                                                              false,
		`<video controls src`:                                                                                                    false,
		`<video src="` + mp4 + `"></video><script>1</script>`:                                                                    false,
		`<script>1</script><audio>`:                                                                                              false,
		`<script>1</script><picture><source srcset="data:image/webp;base64,AAAA"><img src="data:,"></picture>`:                   true,
	} {
		os.WriteFile(file, []byte(aPage+tag), 0o600)
		if _, err := readPage(file, filepath.Dir(file)); (err == nil) != ok {
			t.Errorf("%.90s: %v", tag, err)
		}
	}
}

// A page's script runs only where the browser says it holds to the Connection-Allowlist sent with it; anywhere else, and in
// a page without one, everything is as it was. A misspelt header holds nothing, and says nothing: the e2e's G1 tries them.
func TestPageScript(t *testing.T) {
	dir := t.TempDir()
	def := desk.OrchestratorDef{Name: "personal"}.In(dir)
	b := startBridge(t, desk.Config{StateDir: dir, DataDir: dir, Orchestrators: []desk.OrchestratorDef{def}}, nil, nil)
	cookie, host := pageCookie(t, b), strings.TrimPrefix(b.http.URL, "http://")
	os.MkdirAll(filepath.Join(def.Desk, "pages"), 0o700)
	plain, scripted, updated := strings.Repeat("a", 32), strings.Repeat("b", 32), strings.Repeat("c", 32)
	for name, text := range map[string]string{plain: "<p onclick=1>", scripted: "<ScripT>1</script>", updated + ".000001": "<script>1</script>", updated: "<p>"} {
		os.WriteFile(filepath.Join(def.Desk, "pages", name+".html"), []byte(aPage+text), 0o600)
	}
	at := "" // the Host asked for, if another
	get := func(path, ua, cookie string) (int, http.Header, string) {
		t.Helper()
		req, _ := http.NewRequest("GET", b.http.URL+path, nil)
		if req.Host = at; at != "" {
			req.Header.Set("X-Forwarded-Proto", "https") // as tailscale serve says it
		}
		req.Header.Set("Cookie", cookie)
		if ua != "" {
			req.Header.Set("Sec-CH-UA", ua)
		}
		res, err := http.DefaultClient.Do(req) // the CSP that goes with the allowlist, or without it: headerCheck's
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		body, _ := io.ReadAll(res.Body)
		return res.StatusCode, res.Header, string(body)
	}
	chrome := func(v string) string {
		return `"Google Chrome";v="` + v + `", "Not/A)Brand";v="8", "Chromium";v="` + v + `"`
	}
	for _, c := range []struct {
		path, ua string
		runs     bool
	}{
		{scripted, chrome("159"), true},
		{scripted, chrome("160"), true},
		{scripted, chrome("201"), true},
		{updated + "/1", chrome("159"), true},
		{updated, chrome("159"), false}, // each version by what is in it
		{plain, chrome("159"), false},
		{scripted, chrome("158"), false},
		{scripted, chrome("99"), false},
		{scripted, chrome("15"), false},
		{scripted, chrome("1599"), false},
		{scripted, `"Not Chromium";v="159"`, false},
		{scripted, "", false}, // Firefox, Safari, plain http
	} {
		want := ""
		if c.runs {
			want = `("http://` + host + `/page/*")`
		}
		code, hd, body := get("/page/"+c.path, c.ua, cookie)
		if got := hd.Values("Connection-Allowlist"); code != 200 || strings.Join(got, "|") != want || strings.Contains(body, "/page/open?u=") != c.runs {
			t.Errorf("%s in %s: %d %q %s", c.path, c.ua, code, got, body)
		}
	}
	for _, path := range []string{"/page/", "/page/" + strings.Repeat("0", 32), "/page/open?u=https://a.example"} { // the bridge's own
		if _, hd, _ := get(path, chrome("159"), cookie); hd.Get("Connection-Allowlist") != "" {
			t.Errorf("%s: %v", path, hd)
		}
	}

	for h, runs := range map[string]bool{"pc.example.ts.net": true, "localhost:8390": true, "[::1]:8390": false, "a*b": false} {
		at = h
		_, hd, _ := get("/page/"+scripted, chrome("159"), cookie)
		if got := hd.Get("Connection-Allowlist"); (got != "") != runs || runs && got != `("https://`+h+`/page/*")` {
			t.Errorf("at %s: %q", h, got)
		}
	}
	at = ""

	// the way out of it: the address shown, as text and as a link, to a browser that has the cookie
	to := "https://a.example/x?q=1&b=<b>\"'"
	if code, _, body := get("/page/open?u="+url.QueryEscape(to), "", cookie); code != 200 || !strings.Contains(body, "Open a.example?") ||
		!strings.Contains(body, `<a href="https://a.example/x?q=1&amp;b=%3cb%3e%22%27">https://a.example/x?q=1&amp;b=&lt;b&gt;&#34;&#39;</a>`) {
		t.Errorf("%d %s", code, body)
	}
	for u, want := range map[string]int{"javascript://a.example/%0aalert(1)": 200, "javascript:alert(1)": 404, "mailto:a@b.example": 404, "": 404, "/api/state": 404, "https://%zz": 404, "https://\u0430pple.example/": 404, "https://%E2%80%AEmoc.example/": 404} {
		if code, _, body := get("/page/open?u="+url.QueryEscape(u), "", cookie); code != want || strings.Contains(body, `href="javascript`) {
			t.Errorf("%s: %d %s", u, code, body)
		}
	}
	if code, _, _ := get("/page/open?u=https://a.example", "", ""); code != 404 {
		t.Errorf("without the cookie: %d", code)
	}
}

// A page's video or sound plays from the file alone (data:), and nothing else is let in: no way out of the sandbox, and no
// script; where its script runs, that alone, and no video or sound, which the script could make a playlist of.
func TestPagePolicy(t *testing.T) {
	parts := func(policy string) map[string]string {
		got := map[string]string{}
		for d := range strings.SplitSeq(policy, "; ") {
			k, v, _ := strings.Cut(d, " ")
			got[k] = v
		}
		return got
	}
	want := map[string]string{
		"sandbox": "allow-popups allow-popups-to-escape-sandbox", "default-src": "'none'", "style-src": "'unsafe-inline'",
		"img-src": "data:", "media-src": "data:", "font-src": "data:",
		"base-uri": "'none'", "form-action": "'none'", "frame-ancestors": "'none'",
	}
	if got := parts(pagePolicy); !maps.Equal(got, want) {
		t.Errorf("%v, want %v", got, want)
	}
	want["sandbox"], want["script-src"] = "allow-scripts "+want["sandbox"], "'unsafe-inline'"
	delete(want, "media-src")
	if got := parts(scriptPolicy); !maps.Equal(got, want) {
		t.Errorf("with its script: %v, want %v", got, want)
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
	if got := pagesMarks(t, b.testBridge); !slices.Equal(got, []int64{2}) {
		t.Errorf("the State's pages after two updates: %v", got)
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
	if out, isErr := call("<iframe>", id("a")); !isErr || !strings.Contains(out, "<iframe>") {
		t.Errorf("an update with a frame: %v %s", isErr, out)
	}
	if after := names(pages); !slices.Equal(before, after) || !slices.Equal(names(other), []string{id("b") + ".html"}) {
		t.Errorf("a refused update changed the pages: %v, then %v", before, after)
	}

	// a Desk that forgot the id asks for its pages
	st, err := os.Stat(filepath.Join(pages, id("a")+".html"))
	if err != nil {
		t.Fatal(err)
	}
	if out, isErr := tool(map[string]any{}); isErr || !strings.HasSuffix(out, "\n"+id("a")+" "+st.ModTime().Format("2006-01-02 15:04")+" three") || strings.Contains(out, id("c")) {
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

// The app's list: a Desk's own pages with their versions, by their last update, those past their time not among them; what a
// title says is its text, on one line, cut at maxTitle. It is the token's, no cookie's.
func TestPagesRoute(t *testing.T) {
	dir := t.TempDir()
	defs := []desk.OrchestratorDef{desk.OrchestratorDef{Name: "personal"}.In(dir), desk.OrchestratorDef{Name: "work"}.In(dir)}
	b := startBridge(t, desk.Config{StateDir: dir, DataDir: dir, Orchestrators: defs}, nil, nil)
	get := func(name string, want ...deskPage) {
		t.Helper()
		code, body, _ := b.do(t, "GET", "/api/orchestrators/"+name+"/pages", b.token, nil)
		var got struct{ Pages []deskPage }
		if err := json.Unmarshal([]byte(body), &got); code != 200 || err != nil || !reflect.DeepEqual(got.Pages, append([]deskPage{}, want...)) {
			t.Errorf("%s: %d %s, want %+v", name, code, body, want)
		}
	}
	get("personal")

	now, id := time.Now().Truncate(time.Millisecond), func(c string) string { return strings.Repeat(c, 32) }
	put := func(d int, name, html string, age time.Duration) {
		p := filepath.Join(defs[d].Desk, "pages", name)
		os.MkdirAll(filepath.Dir(p), 0o700)
		os.WriteFile(p, []byte("<!doctype html>"+html), 0o600)
		os.Chtimes(p, time.Time{}, now.Add(-age))
	}
	put(0, id("1")+".html", "<TITLE lang=en>\n a &lt;script&gt;1&lt;/script&gt;\n <b>b</b> </TITLE>", 2*time.Hour)
	put(0, id("2")+".000001.html", "<title>before</title>", pageKept+time.Hour)
	put(0, id("2")+".000004.html", "<title>before</title>", time.Minute)
	put(0, id("2")+".html", "<title>since</title>", time.Hour)
	put(0, id("3")+".html", "<title>expired</title>", pageKept+time.Hour)
	put(0, id("4")+".html", "<title>"+strings.Repeat("あ", 500)+"</title>", 3*time.Hour)
	put(0, id("5")+".html", "<title> </title>", 4*time.Hour)
	put(0, id("6")+".html", "<style>"+strings.Repeat(" ", titleWithin)+"</style><title>too far</title>", pageKept-time.Hour)
	put(0, "notes.html", "<title>not a page</title>", 0)
	put(0, id("7"), "<title>not one either</title>", 0)
	put(1, id("8")+".html", "<title>another Desk's</title>", 0)
	v := func(n int, age time.Duration) deskPageVersion { return deskPageVersion{n, now.Add(-age).UnixMilli()} }
	row := func(c, title string, versions ...deskPageVersion) deskPage {
		return deskPage{id(c), title, versions[0].At, versions[0].At + pageKept.Milliseconds(), versions}
	}
	get("personal", row("2", "since", v(5, time.Hour), v(4, time.Minute), v(1, pageKept+time.Hour)),
		row("1", "a <script>1</script> <b>b</b>", v(1, 2*time.Hour)), row("4", strings.Repeat("あ", maxTitle)+"…", v(1, 3*time.Hour)),
		row("5", "Untitled page", v(1, 4*time.Hour)), row("6", "Untitled page", v(1, pageKept-time.Hour)))
	get("work", row("8", "another Desk's", v(1, 0)))
	if code, body, _ := b.do(t, "GET", "/api/orchestrators/x/pages", b.token, nil); code != 404 {
		t.Errorf("no such Desk: %d %s", code, body)
	}
}

// pagesMarks is each Desk's `pages` in b's State.
func pagesMarks(t *testing.T, b *testBridge) (marks []int64) {
	t.Helper()
	_, body, _ := b.do(t, "GET", "/api/state", b.token, nil)
	var st struct{ Orchestrators []struct{ Pages int64 } }
	if err := json.Unmarshal([]byte(body), &st); err != nil {
		t.Fatal(err)
	}
	for _, o := range st.Orchestrators {
		marks = append(marks, o.Pages)
	}
	return marks
}

// The token deletes a page, every version, whether its time is past or not, and the State says so. Nothing else does: no
// cookie, whoever sends it (a worker's page, another site, the app's own origin), nor what isn't the id of that Desk's page.
func TestPageDeleteRoute(t *testing.T) {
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
			os.WriteFile(filepath.Join(pages, n+".html"), []byte(aPage), 0o600)
		}
	}
	all, one := files(), "/api/orchestrators/personal/pages/"
	send := func(method, path string, headers ...string) (int, string) {
		t.Helper()
		req, _ := http.NewRequest(method, b.http.URL+path, nil)
		for i := 0; i < len(headers); i += 2 {
			req.Header.Set(headers[i], headers[i+1])
		}
		res, err := http.DefaultClient.Do(req) // its security headers: headerCheck's
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		for k := range res.Header {
			if strings.HasPrefix(k, "Access-Control-") { // it would let another site's request, or its Authorization, through
				t.Errorf("%s %s: %s", method, path, k)
			}
		}
		body, _ := io.ReadAll(res.Body)
		return res.StatusCode, string(body)
	}
	token := []string{"Authorization", "Bearer " + b.token}
	for _, c := range []struct {
		what, method, path string
		headers            []string
		status             int
	}{
		{"the app's own origin, by the cookie", "DELETE", one + id("1"), []string{"Cookie", cookie, "Origin", b.http.URL, "Sec-Fetch-Site", "same-origin"}, 401},
		{"a worker's page, were its script let out", "DELETE", one + id("1"), []string{"Cookie", cookie, "Origin", "null", "Sec-Fetch-Site", "cross-site"}, 401},
		{"another site", "DELETE", one + id("1"), []string{"Cookie", cookie, "Origin", "https://a.example", "Sec-Fetch-Site", "cross-site"}, 401},
		{"another site asking first", "OPTIONS", one + id("1"), []string{"Origin", "https://a.example", "Access-Control-Request-Method", "DELETE", "Access-Control-Request-Headers", "authorization"}, 401},
		{"nobody", "DELETE", one + id("1"), nil, 401},
		{"another token", "DELETE", one + id("1"), []string{"Authorization", "Bearer " + strings.Repeat("0", len(b.token))}, 401},
		{"the token in the address", "DELETE", one + id("1") + "?token=" + b.token, nil, 401},
		{"the token as a cookie", "DELETE", one + id("1"), []string{"Cookie", "yoicks_page=" + b.token}, 401},
		{"the cookie's value as the token", "DELETE", one + id("1"), []string{"Authorization", "Bearer " + strings.TrimPrefix(cookie, "yoicks_page=")}, 401},
		{"a page's own address", "DELETE", "/page/" + id("1"), []string{"Cookie", cookie, "Origin", b.http.URL}, 200},
		{"another method", "POST", one + id("1"), token, 404},
		{"another Desk's page", "DELETE", one + id("3"), token, 200},
		{"a page that isn't there", "DELETE", one + id("0"), token, 200},
		{"no such Desk", "DELETE", "/api/orchestrators/x/pages/" + id("1"), token, 404},
		{"a file that is no page", "DELETE", one + "notes", token, 404},
		{"one version", "DELETE", one + id("2") + ".000001", token, 404},
		{"a path", "DELETE", one + "..%2fpages%2f" + id("1"), token, 404},
		{"no id", "DELETE", one, token, 404},
	} {
		if code, body := send(c.method, c.path, c.headers...); code != c.status {
			t.Errorf("%s: %d %s", c.what, code, body)
		}
		if left := files(); !slices.Equal(left, all) {
			t.Fatalf("%s deleted: %v left", c.what, left)
		}
	}
	ats := func() (out []int64) { // of page 1 and the other Desk's
		for _, p := range []string{filepath.Join(defs[0].Desk, "pages", id("1")+".html"), filepath.Join(defs[1].Desk, "pages", id("3")+".html")} {
			if i, err := os.Stat(p); err == nil {
				out = append(out, i.ModTime().UnixNano())
			}
		}
		return out
	}
	was, wasAt := pagesMarks(t, b), ats()
	if code, body := send("DELETE", one+id("2"), token...); code != 200 {
		t.Errorf("%d %s", code, body)
	}
	if got := ats(); len(got) != 2 || !slices.Equal(got, wasAt) { // else those left would pass for just updated
		t.Errorf("the times of the pages left: %v, then %v", wasAt, got)
	}
	if left := files(); !slices.Equal(left, []string{id("1"), "notes", id("3"), id("4")}) {
		t.Errorf("left: %v", left)
	}
	if got := pagesMarks(t, b); got[0] == was[0] || got[1] != was[1] {
		t.Errorf("the State's pages: %v, then %v", was, got)
	}
	if code, body := send("GET", "/page/"+id("2"), "Cookie", cookie); code != 404 || !strings.Contains(body, "No such page") {
		t.Errorf("the deleted page: %d %s", code, body)
	}
	last := filepath.Join(defs[1].Desk, "pages", id("4")+".html")
	os.Chtimes(last, time.Time{}, time.Now().Add(-pageKept-time.Hour))
	if code, _ := send("DELETE", "/api/orchestrators/work/pages/"+id("4"), token...); code != 200 || slices.Contains(files(), id("4")) {
		t.Errorf("one past its time: %d, %v left", code, files())
	}
	if os.Getuid() != 0 { // root deletes from any dir
		os.Chmod(filepath.Dir(last), 0o500)
		defer os.Chmod(filepath.Dir(last), 0o700)
		if code, body := send("DELETE", "/api/orchestrators/work/pages/"+id("3"), token...); code != 500 || !slices.Contains(files(), id("3")) {
			t.Errorf("one that can't go: %d %s", code, body)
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
	was := pagesMarks(t, b)
	if code, body := send("POST", "", sure, "Origin", b.http.URL); code != 303 { // over plain http: no Sec-Fetch-Site
		t.Errorf("sure: %d %s", code, body)
	}
	if got := pagesMarks(t, b); got[0] == was[0] || got[1] == was[1] {
		t.Errorf("the State's pages: %v, then %v", was, got)
	}
	if left := files(); !slices.Equal(left, []string{"notes", id("4")}) {
		t.Errorf("left: %v", left)
	}

	// one whose time ran out while it asked goes too
	last := filepath.Join(defs[1].Desk, "pages", id("4")+".html")
	os.Chtimes(last, time.Time{}, time.Now().Add(-pageKept-time.Hour))
	// a version that can't go keeps those after it, so the page stays the one it was
	page{id("4"), []pageVersion{{1, last + ".none", time.Now()}, {2, last, time.Now()}}}.drop(2)
	if _, err := os.Stat(last); err != nil {
		t.Errorf("the latest went before an older one: %v", err)
	}
	send("POST", "", "sure=1&id="+id("4"), own...)
	if left := files(); !slices.Equal(left, []string{"notes"}) {
		t.Errorf("left: %v", left)
	}
}
