package httpapi

// The bearer token every /api and /ws request needs.

import (
	"crypto/rand"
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
	if err := os.MkdirAll(stateDir, 0o700); err != nil {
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

// ExtractToken is the token of `Authorization: Bearer …`, else the token query
// parameter, else nil.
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
	if tok := QueryParam(r.URL.RawQuery, "token"); tok != "" {
		return &tok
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
