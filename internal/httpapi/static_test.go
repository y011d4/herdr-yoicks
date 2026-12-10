package httpapi

import (
	"bytes"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
	"testing/fstest"
)

var web = fstest.MapFS{
	"index.html":                 {Data: []byte("<!doctype html>")},
	"index.html.gz":              {Data: []byte("gz(<!doctype html>)")}, // the bridge sends a copy as is
	"app.js":                     {Data: []byte("app()")},
	"sw.js":                      {Data: []byte("sw()")},
	"style.css":                  {Data: []byte("body{}")},
	"icons/icon-192.png":         {Data: []byte("png")},
	"notes.bin":                  {Data: []byte("?")},
	"assets/index-abcd1234.js":   {Data: []byte("app()")},
	"assets/big-abcd1234.css":    {Data: []byte(strings.Repeat("body{color:red}", 100))},
	"assets/big-abcd1234.css.br": {Data: []byte("br(big css)")},
	"assets/big-abcd1234.css.gz": {Data: []byte("gz(big css)")},
}

func get(method, path string, header map[string]string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(method, "/", nil)
	for k, v := range header {
		req.Header.Set(k, v)
	}
	rec := httptest.NewRecorder()
	ServeStatic(web, rec, req, path)
	return rec
}

// A file's type and caching by its name; a dir, a missing file or a path as sent that leaves the root, not served.
func TestServeStatic(t *testing.T) {
	for _, c := range []struct {
		path        string
		status      int
		mime, cache string
	}{
		{"/", 200, "text/html; charset=utf-8", "no-cache"},
		{"/app.js", 200, "application/javascript; charset=utf-8", ""},
		{"/sw.js", 200, "application/javascript; charset=utf-8", "no-cache"},
		{"/style.css", 200, "text/css; charset=utf-8", ""},
		{"/icons/icon-192.png", 200, "image/png", ""},
		{"/notes.bin", 200, "application/octet-stream", ""},
		{"/assets/index-abcd1234.js", 200, "application/javascript; charset=utf-8", "public, max-age=31536000, immutable"},
		{"/icons", 404, "application/json", ""},
		{"/missing.js", 404, "application/json", ""},
		{"/../secret", 403, "application/json", ""},
		{"/icons/../../x", 403, "application/json", ""},
		{"/%2e%2e/secret", 404, "application/json", ""},
	} {
		rec := get("GET", c.path, nil)
		if h := rec.Header(); rec.Code != c.status || h.Get("Content-Type") != c.mime || h.Get("Cache-Control") != c.cache {
			t.Errorf("%s: %d %q %q, want %d %q %q", c.path, rec.Code, h.Get("Content-Type"), h.Get("Cache-Control"), c.status, c.mime, c.cache)
		}
	}
}

// A file goes as the best of the build's copies (.br, then .gz) that the client accepts, under its own ETag, and Vary
// says so whenever a copy exists; If-None-Match, ranges and HEAD apply to the body sent.
func TestServeStaticEncodings(t *testing.T) {
	const css = "/assets/big-abcd1234.css"
	copies := map[string][]byte{"": web["assets/big-abcd1234.css"].Data,
		"br": web["assets/big-abcd1234.css.br"].Data, "gzip": web["assets/big-abcd1234.css.gz"].Data}
	identity := get("GET", css, nil)
	plainTag := identity.Header().Get("ETag")
	if identity.Code != 200 || identity.Header().Get("Content-Encoding") != "" || !bytes.Equal(identity.Body.Bytes(), copies[""]) ||
		identity.Header().Get("Vary") != "Accept-Encoding" || !strings.HasPrefix(plainTag, `"`) {
		t.Fatalf("no Accept-Encoding: %d %v", identity.Code, identity.Header())
	}
	for accept, want := range map[string]string{
		"gzip, deflate, br, zstd": "br", "BR": "br", "br, gzip ; q=1": "br", "br;q=0, gzip": "gzip", "GZIP;Q=0.5": "gzip",
		"br;q=0.1, gzip;q=1": "gzip", "gzip;q=0.5, br;q=0.5": "br", "gzip;q=0.8, br": "br", "br;q=x, gzip;q=0.1": "gzip",
		"gzip;q=0": "", "gzip; q=0.000": "", "gzip;q=x": "", "deflate, zstd": "", "*": "", "": "",
	} {
		rec := get("GET", css, map[string]string{"Accept-Encoding": accept})
		if rec.Code != 200 || rec.Header().Get("Content-Encoding") != want || !bytes.Equal(rec.Body.Bytes(), copies[want]) ||
			rec.Header().Get("Vary") != "Accept-Encoding" || rec.Header().Get("Cache-Control") != "public, max-age=31536000, immutable" {
			t.Errorf("Accept-Encoding %q: %d %v %q, want %q", accept, rec.Code, rec.Header(), rec.Body.String(), want)
		}
		if tag := rec.Header().Get("ETag"); want != "" && tag != strings.TrimSuffix(plainTag, `"`)+"-"+want+`"` {
			t.Errorf("Accept-Encoding %q: ETag %s (plain %s)", accept, tag, plainTag)
		}
	}
	br := map[string]string{"Accept-Encoding": "br, gzip"}
	brTag := get("GET", css, br).Header().Get("ETag")
	if rec := get("GET", css, map[string]string{"Accept-Encoding": "br", "If-None-Match": brTag}); rec.Code != 304 || rec.Body.Len() != 0 {
		t.Errorf("If-None-Match of the brotli one: %d, want 304", rec.Code)
	}
	if rec := get("GET", css, map[string]string{"Accept-Encoding": "br", "If-None-Match": plainTag}); rec.Code != 200 || rec.Header().Get("Content-Encoding") != "br" {
		t.Errorf("If-None-Match of the plain one, asking br: %d %v, want 200 br", rec.Code, rec.Header())
	}
	if rec := get("GET", css, map[string]string{"If-None-Match": plainTag}); rec.Code != 304 {
		t.Errorf("If-None-Match of the plain one: %d, want 304", rec.Code)
	}
	if rec := get("GET", css, map[string]string{"Accept-Encoding": "br", "Range": "bytes=0-3"}); rec.Code != 206 ||
		!bytes.Equal(rec.Body.Bytes(), copies["br"][:4]) || rec.Header().Get("Content-Range") != "bytes 0-3/"+strconv.Itoa(len(copies["br"])) {
		t.Errorf("a range of the brotli one: %d %v", rec.Code, rec.Header())
	}
	if rec := get("HEAD", css, br); rec.Code != 200 || rec.Body.Len() != 0 || rec.Header().Get("ETag") != brTag ||
		rec.Header().Get("Content-Encoding") != "br" {
		t.Errorf("HEAD: %d %v", rec.Code, rec.Header())
	}
	// a file with only a gzip copy goes gzipped to a client that would take br
	if rec := get("GET", "/index.html", br); rec.Header().Get("Content-Encoding") != "gzip" || rec.Body.String() != "gz(<!doctype html>)" {
		t.Errorf("index.html: %v %q", rec.Header(), rec.Body.String())
	}
	// a file without copies (a body compression would only grow, a PNG) stays plain, with no Vary
	for _, path := range []string{"/app.js", "/icons/icon-192.png"} {
		if rec := get("GET", path, br); rec.Code != 200 || rec.Header().Get("Content-Encoding") != "" || rec.Header().Get("Vary") != "" {
			t.Errorf("%s: %v", path, rec.Header())
		}
	}
}
