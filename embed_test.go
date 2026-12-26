package yoicks

import (
	"bytes"
	"compress/gzip"
	"io"
	"io/fs"
	"os"
	"regexp"
	"strings"
	"testing"
)

// The size budgets of a cold open (index.html, the JS it names, the CSS and the manifest), of that JS alone and of all
// the JS (the rarely opened screens' chunks too: web/src/app/lazy.tsx). Over one, look at what grew first; raise one only
// with the user's approval, in its PR.
const (
	// what a phone downloads: the bridge sends these files' brotli copies to a browser over
	// HTTPS (all of them accept br there; internal/httpapi/static.go)
	coldOpenBudget = 221_000
	// what it parses and compiles before the first screen, whatever the transfer
	initialJSBudget = 680_000
	// and with the lazy chunks, loaded once that screen is drawn
	totalJSBudget = 755_000
)

// the scripts index.html loads: its entry and what it preloads
var htmlScript = regexp.MustCompile(`(?:src|href)="/(assets/[^"]+\.js)"`)

// a class of Mantine's CSS: m_ and a hash, each component's own, in the JS as in the CSS
var mantineClass = regexp.MustCompile(`\bm_[0-9a-f]{6,8}\b`)

// TestWebBuild checks the embedded web/dist (pnpm run build:web): the files the app
// and its SW name, one CSS file and one entry script (index-<hash>.js: scripts/redeploy.sh
// and tools/e2e read its hash, the app shows it), each JS file in sw.js's list, a filled-in
// sw.js, each text file's .br and .gz copy (vite.config.ts's precompress), the CSS of each
// Mantine component the JS draws, and the size budgets. Without a web build (only embed.go's
// placeholder) it skips: CI's web job builds the web UI and runs it with YOICKS_REQUIRE_WEB=1,
// which makes that a failure.
func TestWebBuild(t *testing.T) {
	if _, err := fs.Stat(Web, "web/dist"); err != nil {
		if os.Getenv("YOICKS_REQUIRE_WEB") != "" {
			t.Fatalf("YOICKS_REQUIRE_WEB is set, but web/dist isn't built: %v", err)
		}
		t.Skip("web/dist isn't built (pnpm run build:web); CI's web job runs this test")
	}
	web, err := fs.Sub(Web, "web/dist")
	if err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"index.html", "sw.js", "manifest.webmanifest", "favicon.ico", "favicon.svg",
		"icons/icon-192.png", "icons/icon-512.png", "icons/maskable-512.png", "icons/apple-touch-icon.png", "icons/lockup.svg"} {
		if _, err := fs.Stat(web, name); err != nil {
			t.Errorf("%s: %v", name, err)
		}
	}
	cold := []string{"index.html", "manifest.webmanifest"}
	css, _ := fs.Glob(web, "assets/*.css")
	if len(css) != 1 {
		t.Errorf("assets/*.css: %v, want exactly one file", css)
	}
	cold = append(cold, css...)
	html, _ := fs.ReadFile(web, "index.html")
	initial := map[string]bool{}
	for _, m := range htmlScript.FindAllStringSubmatch(string(html), -1) {
		initial[m[1]] = true
		cold = append(cold, m[1])
	}
	if entry, _ := fs.Glob(web, "assets/index-*.js"); len(entry) != 1 || !initial[entry[0]] {
		t.Errorf("assets/index-*.js: %v, want exactly one file, index.html's script (%v)", entry, initial)
	}
	js, _ := fs.Glob(web, "assets/*.js")
	sw, err := fs.ReadFile(web, "sw.js")
	if err == nil && strings.Contains(string(sw), "__SW_") {
		t.Error("sw.js still has a __SW_ placeholder")
	}
	for _, name := range js {
		if !strings.Contains(string(sw), `"/`+name+`"`) {
			t.Errorf("%s isn't in sw.js's list: offline, it wouldn't load", name)
		}
	}
	// app.css lists Mantine's CSS by component: one in the JS (the lazy chunks too) and not in the list has no style
	styled, classes := map[string]bool{}, 0
	for _, name := range css {
		data, _ := fs.ReadFile(web, name)
		for _, c := range mantineClass.FindAllString(string(data), -1) {
			styled[c] = true
		}
	}
	for _, name := range js {
		data, _ := fs.ReadFile(web, name)
		for _, c := range mantineClass.FindAllString(string(data), -1) {
			if classes++; !styled[c] {
				t.Errorf("%s draws a Mantine component whose CSS isn't in web/app.css's list: add the file that has .%s "+
					"(grep -l %[2]s node_modules/@mantine/core/styles/*.layer.css)", name, c)
			}
		}
	}
	if classes == 0 {
		t.Error("no Mantine class (m_<hash>) in the JS: has Mantine renamed them? The check above needs them")
	}
	sent, initialJS, totalJS := 0, 0, 0
	counted := map[string]bool{}
	// the cold open, then the lazy chunks (their copies checked, their size the total's)
	for _, name := range append(append(cold, js...), "sw.js") {
		if counted[name] {
			continue
		}
		counted[name] = true
		data, err := fs.ReadFile(web, name)
		if err != nil {
			t.Fatal(err)
		}
		br, err := fs.ReadFile(web, name+".br")
		if err != nil {
			t.Errorf("%s: no brotli copy: %v", name, err)
		}
		// a gzip copy of another file (or of an older build) would break the page; the
		// brotli one comes from the same loop
		if gz, err := fs.ReadFile(web, name+".gz"); err != nil {
			t.Errorf("%s: no gzip copy: %v", name, err)
		} else if zr, err := gzip.NewReader(bytes.NewReader(gz)); err != nil {
			t.Errorf("%s.gz: %v", name, err)
		} else if plain, err := io.ReadAll(zr); err != nil || !bytes.Equal(plain, data) {
			t.Errorf("%s.gz isn't %s gzipped (%v)", name, name, err)
		}
		if strings.HasSuffix(name, ".js") && name != "sw.js" {
			totalJS += len(data)
			if !initial[name] {
				continue // a lazy chunk: not in the cold open
			}
			initialJS += len(data)
		}
		if name == "sw.js" {
			continue
		}
		if br != nil {
			data = br
		}
		sent += len(data)
	}
	t.Logf("a cold open: %d bytes sent (brotli), %d bytes of JS; %d bytes of JS in all (%d files)", sent, initialJS, totalJS, len(js))
	if sent > coldOpenBudget {
		t.Errorf("a cold open sends %d bytes (%v), over the %d budget", sent, cold, coldOpenBudget)
	}
	if initialJS > initialJSBudget {
		t.Errorf("a cold open's JS is %d bytes raw, over the %d budget", initialJS, initialJSBudget)
	}
	if totalJS > totalJSBudget {
		t.Errorf("the JS is %d bytes raw in all, over the %d budget", totalJS, totalJSBudget)
	}
}
