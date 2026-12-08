package yoicks

import (
	"bytes"
	"compress/gzip"
	"io"
	"io/fs"
	"os"
	"strings"
	"testing"
)

// The size budgets of a cold open (index.html, the JS, the CSS and the manifest), sized
// for Mantine and Tailwind: a prototype of this UI on them measured ~181 KB gzipped and
// ~538 KB of JS; about a third more is room for the screens still to come (the transfer
// budget was 240 KB gzipped, scaled here by brotli's ratio to gzip on this build, 0.85).
// Over either, look at what grew before raising it.
//
// The cold open was raised from 215 KB to 230 KB on 2026-12-02 (PR #313), once, with room
// for the Desk layout's remaining PRs (5b, 6 and the threads, 7-11): the user judged the
// app fast enough on their phone at 215 KB. If it ever feels slow, the planned way to shrink
// it is to lazy-load the views that are rarely opened (Settings, the schedule editor, crit's
// review). The JS's own budget went from 700 KB to 720 KB with the threads' pane (PR 9, 2026-12-02: 700,928 bytes),
// for the same PRs, and to 725 KB with the last of them, the phone's thread sheet (PR 11, 2026-12-02: 720,782 bytes,
// the question card of #326 and #328, merged beside it, having taken the room left: main 719,114), and to 730 KB with
// the to-do list's notes and Show in chat (2026-12-06: 726,382 bytes, main 724,732), and to 745 KB with Recent activity
// (the right pane and the phone's tab, 2026-12-06: 742,540 bytes, main 726,382), which also took the cold open past 230 KB
// (232,036, main 227,412): 235 KB, the user's to approve in its PR. And to 755 KB with the Desk chat's topic filter (2026-12-07:
// 752,447 bytes, main 742,540; its cold open 234,542). Then down to 740 KB with the threads taken out (2026-12-07:
// 736,092 bytes, main 754,067); its cold open, 230,330 (main 234,878), is still over 230 KB, so that budget stays.
// Down to 725 KB and 230 KB with Recent activity taken out (2026-12-07: 722,122 bytes, main 736,092; its cold open 226,353).
// Up to 730 KB with the topics in a PC's right pane (2026-12-08: 727,140 bytes, main 721,534; its cold open 227,678), the
// user's to approve in its PR.
const (
	// what a phone downloads: the bridge sends these files' brotli copies to a browser over
	// HTTPS (all of them accept br there; internal/bridge/http.go)
	coldOpenBudget = 230_000
	// what it parses and compiles, whatever the transfer
	jsRawBudget = 730_000
)

// TestWebBuild checks the embedded web/dist (pnpm run build:web): the files the app
// and its SW name, one JS and one CSS file (no chunks, vite.config.ts), a filled-in
// sw.js, each text file's .br and .gz copy (vite.config.ts's precompress), and the size
// budgets. Without a web build (only embed.go's placeholder) it skips: CI's web job
// builds the web UI and runs it with YOICKS_REQUIRE_WEB=1, which makes that a failure.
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
	for _, pattern := range []string{"assets/*.js", "assets/*.css"} {
		names, _ := fs.Glob(web, pattern)
		if len(names) != 1 {
			t.Errorf("%s: %v, want exactly one file", pattern, names)
		}
		cold = append(cold, names...)
	}
	if sw, err := fs.ReadFile(web, "sw.js"); err == nil && strings.Contains(string(sw), "__SW_") {
		t.Error("sw.js still has a __SW_ placeholder")
	}
	sent, jsRaw := 0, 0
	for _, name := range append(cold, "sw.js") {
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
		if name == "sw.js" {
			continue
		}
		if strings.HasSuffix(name, ".js") {
			jsRaw += len(data)
		}
		if br != nil {
			data = br
		}
		sent += len(data)
	}
	t.Logf("a cold open: %d bytes sent (brotli), %d bytes of JS", sent, jsRaw)
	if sent > coldOpenBudget {
		t.Errorf("a cold open sends %d bytes (%v), over the %d budget", sent, cold, coldOpenBudget)
	}
	if jsRaw > jsRawBudget {
		t.Errorf("the JS is %d bytes raw, over the %d budget", jsRaw, jsRawBudget)
	}
}
