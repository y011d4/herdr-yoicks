package app

import (
	"context"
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

// A Desk's page tool copies a page of an agent of its account, from the agent's checkout or the temp dir, and only the
// browser the app is signed in on gets it, sandboxed.
func TestPage(t *testing.T) {
	needsAccounts(t)
	tmp, outside := t.TempDir(), t.TempDir()
	b, _ := workerBridge(t, "idle", nil) // w1's cwd is b.home
	t.Setenv("TMPDIR", tmp)
	stranger := exec.Command("sleep", "60") // of another account: another HOME's
	stranger.Env = []string{"HOME=" + outside}
	if err := stranger.Start(); err != nil {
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
		body := make([]byte, 1000)
		n, _ := res.Body.Read(body)
		res.Body.Close()
		if res.StatusCode != c.status || (string(body[:n]) == aPage) != (c.status == 200) {
			t.Errorf("%s: %d %s", c.what, res.StatusCode, body[:n])
		}
		if hd := res.Header; c.status != 401 && (hd.Get("Cache-Control") != "no-store" || hd.Get("X-DNS-Prefetch-Control") != "off") {
			t.Errorf("%s: %v", c.what, hd)
		}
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
