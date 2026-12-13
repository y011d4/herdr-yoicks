package httpapi

import "net/http"

// AppPolicy is the web UI's CSP: only its own files run as script (index.html has no inline one; the service worker and
// the lazy chunks are its files), no plugin, no <base>, and no other page frames it. Styles, images, the WS and the
// manifest are left open: Mantine writes inline styles, a pasted image shows as a blob:.
const AppPolicy = "script-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'"

// Security is the headers every answer of the bridge carries, set by Secure before anything answers; a review's
// (internal/review) sets its own CSP over AppPolicy, and the rest stand over crit's.
var Security = map[string]string{
	"Content-Security-Policy": AppPolicy,
	"X-Content-Type-Options":  "nosniff",
	"Referrer-Policy":         "no-referrer", // nor an old connect link's ?token= nor the tailnet's name to another site
}

// Secure sets Security's headers on h.
func Secure(h http.Header) {
	for k, v := range Security {
		h.Set(k, v)
	}
}
