package httpapi

import (
	"net/http/httptest"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
)

// InitAuth makes a 32-hex token once and keeps it (an older 64-hex one too), always 0600: a loose valid file is
// tightened in place, an invalid one replaced by a new file, never written into; a dir it can't make is an error.
func TestInitAuth(t *testing.T) {
	dir := t.TempDir()
	tok, err := InitAuth(dir)
	if again, _ := InitAuth(dir); err != nil || !regexp.MustCompile(`^[0-9a-f]{32}$`).MatchString(tok) || again != tok {
		t.Fatalf("%q %v, then %q", tok, err, again)
	}
	for _, c := range []struct {
		old  string
		mode os.FileMode
		keep bool
	}{
		{strings.Repeat("ab", 32), 0o600, true},
		{strings.Repeat("cd", 16), 0o644, true},
		{"not a token", 0o644, false},
	} {
		dir := t.TempDir()
		path := filepath.Join(dir, "token")
		os.WriteFile(path, []byte(c.old), c.mode)
		os.Chmod(path, c.mode)
		before, _ := os.Stat(path)
		tok, err := InitAuth(dir)
		after, _ := os.Stat(path)
		b, _ := os.ReadFile(path)
		entries, _ := os.ReadDir(dir)
		if err != nil || (tok == c.old) != c.keep || string(b) != tok || after.Mode().Perm() != 0o600 || len(entries) != 1 ||
			!c.keep && os.SameFile(before, after) || !VerifyToken(&tok) {
			t.Errorf("%q: %q %v, file %q %v, %d entries", c.old, tok, err, b, after.Mode(), len(entries))
		}
	}
	file := filepath.Join(t.TempDir(), "file")
	os.WriteFile(file, nil, 0o600)
	if _, err := InitAuth(filepath.Join(file, "x")); err == nil {
		t.Error("a state dir under a file: no error")
	}
}

func TestVerifyToken(t *testing.T) {
	tok, _ := InitAuth(t.TempDir())
	for _, c := range []*string{nil, new(""), new(strings.Repeat("0", len(tok))), new("abc"), new(tok[1:]), new(tok + "a"), &tok} {
		if VerifyToken(c) != (c == &tok) {
			t.Errorf("%v: %v", c, !(c == &tok))
		}
	}
}

// The token of Authorization: Bearer (as Node's latin1 header value, trimmed), else of a WebSocket's yoicks.token.
// protocol; never a token query pair (a URL is what access logs keep).
func TestExtractToken(t *testing.T) {
	for _, c := range []struct{ header, url, proto, want string }{
		{"Bearer mytoken123", "/api/state", "", "mytoken123"},
		{"", "/ws?token=mytoken123", "", ""},
		{"", "/api/state?token=mytoken123", "", ""},
		{"Bearer headertoken", "/api/state?token=querytoken", "", "headertoken"},
		{"", "/api/state", "", ""},
		{"Bearer abc\xa0", "/", "", "abc"},
		{"", "/ws", "yoicks, yoicks.token.prototoken", "prototoken"},
		{"", "/ws", "yoicks.token.first,yoicks", "first"},
		{"Bearer headertoken", "/ws", "yoicks, yoicks.token.prototoken", "headertoken"},
		{"", "/ws?token=querytoken", "yoicks, yoicks.token.prototoken", "prototoken"},
		{"", "/ws", "yoicks", ""},
		{"", "/ws", "yoicks, yoicks.token.", ""},
	} {
		req := httptest.NewRequest("GET", c.url, nil)
		if c.header != "" {
			req.Header.Set("Authorization", c.header)
		}
		if c.proto != "" {
			req.Header.Set("Sec-WebSocket-Protocol", c.proto)
		}
		got := ExtractToken(req)
		if c.want == "" && got != nil || c.want != "" && (got == nil || *got != c.want) {
			t.Errorf("%q %q: got %v, want %q", c.header, c.url, got, c.want)
		}
	}
}

// QueryParam reads a query as URLSearchParams does: the first pair of the name, a bad escape kept, + a space, no fragment.
func TestQueryParam(t *testing.T) {
	for q, want := range map[string]string{"lines=%zz&lines=abc": "%zz", "lines=a+b%41%2": "a bA%2", "lines=abc#frag": "abc", "lines=": "", "x=1": ""} {
		if got := QueryParam(q, "lines"); got != want {
			t.Errorf("%q: %q, want %q", q, got, want)
		}
	}
}

// InitAuth makes a state dir that was there already private (0700), as the token file in it.
func TestInitAuthTightensStateDir(t *testing.T) {
	dir := t.TempDir()
	if err := os.Chmod(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	if _, err := InitAuth(dir); err != nil {
		t.Fatal(err)
	}
	if info, _ := os.Stat(dir); info.Mode().Perm() != 0o700 {
		t.Errorf("state dir: %v", info.Mode())
	}
}
