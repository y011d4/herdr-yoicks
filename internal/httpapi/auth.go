package httpapi

// The bearer token every /api and /ws request needs, and the cookie made from it that a page (/page/<id>) needs.

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strings"

	"github.com/y011d4/herdr-yoicks/internal/fsx"
	"github.com/y011d4/herdr-yoicks/internal/model"
)

var authToken []byte

// TokenFormat is a token's: new ones are 32 hex chars (128-bit, easier to share), older versions wrote 64.
var TokenFormat = regexp.MustCompile(`^[0-9a-f]{32,64}$`)

// InitAuth reads stateDir's token, or writes a new one, and makes it the one VerifyToken accepts.
func InitAuth(stateDir string) (string, error) {
	if err := fsx.MkdirPrivate(stateDir); err != nil {
		return "", err
	}
	tokenPath := filepath.Join(stateDir, "token")
	b, err := os.ReadFile(tokenPath)
	tok := model.JSTrim(string(b))
	if err != nil || !TokenFormat.MatchString(tok) {
		buf := make([]byte, 16)
		rand.Read(buf) // never fails (crypto/rand)
		tok = hex.EncodeToString(buf)
		// a new 0600 file renamed over the old one: an existing (invalid) file's looser
		// mode never applies to the new token, even for a moment
		if err := fsx.WritePrivate(tokenPath, []byte(tok)); err != nil {
			return "", err
		}
	}
	// a mode applies only to a file created: an existing token file may be looser, and the token is a bearer credential
	if err := os.Chmod(tokenPath, 0o600); err != nil {
		return "", err
	}
	authToken = []byte(tok)
	return tok, nil
}

// VerifyToken reports whether candidate is the token, in constant time. nil = no token.
func VerifyToken(candidate *string) bool {
	if authToken == nil || candidate == nil || *candidate == "" {
		return false
	}
	c := []byte(*candidate)
	// ConstantTimeCompare needs the same length
	if len(c) != len(authToken) {
		return false
	}
	return subtle.ConstantTimeCompare(c, authToken) == 1
}

// WSProtocol is the WebSocket subprotocol /ws answers with. The web UI offers it beside
// WSTokenProtocol + the token: a browser's WebSocket can set no Authorization header, and a
// URL's query string ends up in a proxy's access log. The answer names WSProtocol alone,
// never the token.
const (
	WSProtocol      = "yoicks"
	WSTokenProtocol = "yoicks.token."
)

// ExtractToken is the token of `Authorization: Bearer …`, else of a WSTokenProtocol
// subprotocol, else nil. Never a query parameter: a URL is what access logs keep.
func ExtractToken(r *http.Request) *string {
	// the header value read as latin1, so the trim below also drops a 0xA0 (no-break space)
	h := r.Header.Get("Authorization")
	var auth strings.Builder
	for i := 0; i < len(h); i++ {
		auth.WriteRune(rune(h[i]))
	}
	if a := auth.String(); strings.HasPrefix(a, "Bearer ") {
		return new(model.JSTrim(a[7:]))
	}
	for _, v := range r.Header.Values("Sec-WebSocket-Protocol") {
		for p := range strings.SplitSeq(v, ",") {
			if tok, ok := strings.CutPrefix(strings.TrimSpace(p), WSTokenProtocol); ok && tok != "" {
				return &tok
			}
		}
	}
	return nil
}

// QueryParam is `new URL(url).searchParams.get(name)`, "" when absent. Unlike
// url.ParseQuery, it doesn't skip a pair with a bad escape or a semicolon (so a
// later pair of the same name never wins) and leaves out a #fragment.
func QueryParam(rawQuery, name string) string {
	rawQuery, _, _ = strings.Cut(rawQuery, "#")
	for _, pair := range strings.Split(rawQuery, "&") {
		k, v, _ := strings.Cut(pair, "=")
		if formDecode(k) == name {
			return formDecode(v)
		}
	}
	return ""
}

// formDecode decodes x-www-form-urlencoded text the way URLSearchParams does: + is
// a space, and a % not followed by two hex digits stays as it is.
func formDecode(s string) string {
	var out []byte
	for i := 0; i < len(s); i++ {
		if s[i] == '%' && i+2 < len(s) {
			if d, err := hex.DecodeString(s[i+1 : i+3]); err == nil {
				out = append(out, d[0])
				i += 2
				continue
			}
		}
		if s[i] == '+' {
			out = append(out, ' ')
		} else {
			out = append(out, s[i])
		}
	}
	return strings.ToValidUTF8(string(out), "�")
}

// pageCookie is what a worker's page (/page/<id>) is served to: made from the token, so it ends with it, it reads pages
// (and deletes them, from their list: internal/app's fromList) and nothing else, and goes to /page/ alone.
const pageCookie = "yoicks_page"

func pageSecret() string {
	m := hmac.New(sha256.New, authToken)
	m.Write([]byte(pageCookie))
	return hex.EncodeToString(m.Sum(nil))
}

// SetPageCookie gives the browser of r, a request with the token, the pages' cookie. Lax, and Secure only over https:
// as a review's (internal/review's Serve).
func SetPageCookie(w http.ResponseWriter, r *http.Request) {
	http.SetCookie(w, &http.Cookie{Name: pageCookie, Value: pageSecret(), Path: "/page/", HttpOnly: true, Secure: Scheme(r) == "https", SameSite: http.SameSiteLaxMode})
}

// Scheme is what r's browser came over: https too where a proxy in front of the bridge (tailscale serve) says so.
func Scheme(r *http.Request) string {
	if r.TLS != nil || strings.EqualFold(r.Header.Get("X-Forwarded-Proto"), "https") {
		return "https"
	}
	return "http"
}

// HasPageCookie reports whether r carries it.
func HasPageCookie(r *http.Request) bool {
	ck, err := r.Cookie(pageCookie)
	return err == nil && authToken != nil && subtle.ConstantTimeCompare([]byte(ck.Value), []byte(pageSecret())) == 1
}
