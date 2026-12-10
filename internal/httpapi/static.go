package httpapi

// The web UI's files.

import (
	"bytes"
	"crypto/sha256"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"path"
	"strconv"
	"strings"
	"time"
)

// An explicit table (not mime.TypeByExtension, which reads the host's
// /etc/mime.types): the same answer on every host.
var mimeTypes = map[string]string{
	".html":        "text/html; charset=utf-8",
	".js":          "application/javascript; charset=utf-8",
	".css":         "text/css; charset=utf-8",
	".webmanifest": "application/manifest+json",
	".png":         "image/png",
	".svg":         "image/svg+xml",
	".ico":         "image/x-icon",
}

// The encodings a web file can have a copy in, next to it under the suffix (the build writes
// them: vite.config.ts's precompress), best first.
var encodings = []struct{ coding, suffix string }{{"br", ".br"}, {"gzip", ".gz"}}

// ServeStatic serves web's file at urlPath (no auth). urlPath is still percent-encoded: files
// are looked up by the encoded name. A file with an encoded copy (the
// build's .br and .gz) goes in the best one the client accepts, under its own ETag;
// http.ServeContent does HEAD, ranges and If-None-Match on whichever body is sent.
func ServeStatic(web fs.FS, w http.ResponseWriter, r *http.Request, urlPath string) {
	rel := urlPath
	if rel == "/" {
		rel = "/index.html"
	}
	// path traversal guard: the resolved path must stay inside the web root
	full := path.Join("/web", rel)
	if full != "/web" && !strings.HasPrefix(full, "/web/") {
		JSONError(w, http.StatusForbidden, "forbidden", "forbidden")
		return
	}
	name := strings.TrimPrefix(strings.TrimPrefix(full, "/web"), "/")
	if name == "" {
		name = "."
	}
	f, err := web.Open(name)
	if err != nil {
		JSONError(w, http.StatusNotFound, "not_found", "not found")
		return
	}
	defer f.Close()
	if st, err := f.Stat(); err != nil || !st.Mode().IsRegular() {
		JSONError(w, http.StatusNotFound, "not_found", "not found")
		return
	}
	ext := path.Ext(name)
	if mime, ok := mimeTypes[ext]; ok {
		w.Header().Set("Content-Type", mime)
	} else {
		w.Header().Set("Content-Type", "application/octet-stream")
	}
	// the service worker and the HTML shell are revalidated, so a new build is found without a cache clear (the SW
	// versions the rest)
	if path.Base(name) == "sw.js" || ext == ".html" {
		w.Header().Set("Cache-Control", "no-cache")
	}
	// the build names everything under assets/ by its content hash: a new build has new names
	if strings.HasPrefix(name, "assets/") {
		w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
	}
	data, err := io.ReadAll(f)
	if err != nil {
		JSONError(w, http.StatusInternalServerError, "internal", err.Error())
		return
	}
	sum := sha256.Sum256(data)
	body, etag := data, fmt.Sprintf("%x", sum[:8])
	accept, best, bestQ := r.Header.Get("Accept-Encoding"), -1, 0.0
	for i, enc := range encodings {
		if _, err := fs.Stat(web, name+enc.suffix); err != nil {
			continue
		}
		w.Header().Set("Vary", "Accept-Encoding")
		if q := quality(accept, enc.coding); q > bestQ { // a tie keeps the earlier, better one
			best, bestQ = i, q
		}
	}
	if best >= 0 {
		enc := encodings[best]
		if encoded, err := fs.ReadFile(web, name+enc.suffix); err == nil {
			body, etag = encoded, etag+"-"+enc.coding
			w.Header().Set("Content-Encoding", enc.coding)
		}
	}
	w.Header().Set("ETag", `"`+etag+`"`)
	http.ServeContent(w, r, "", time.Time{}, bytes.NewReader(body))
}

// quality is the q an Accept-Encoding value gives coding: 1 when listed without one, 0 when
// not listed or unreadable. A bare * doesn't count: identity is always acceptable, so that
// client gets the plain file.
func quality(header, coding string) float64 {
	for _, part := range strings.Split(header, ",") {
		c, params, _ := strings.Cut(part, ";")
		if !strings.EqualFold(strings.TrimSpace(c), coding) {
			continue
		}
		for _, p := range strings.Split(params, ";") {
			if k, v, _ := strings.Cut(strings.TrimSpace(p), "="); strings.EqualFold(k, "q") {
				if q, err := strconv.ParseFloat(strings.TrimSpace(v), 64); err == nil {
					return q
				}
				return 0
			}
		}
		return 1
	}
	return 0
}
