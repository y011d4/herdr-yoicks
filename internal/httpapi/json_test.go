package httpapi

import (
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"testing/iotest"

	"github.com/y011d4/herdr-yoicks/internal/model"
)

// A body: a JSON object up to its limit (empty: {}); too big, 413; unreadable or not an object, 400; answered once.
func TestReadBody(t *testing.T) {
	read := func(body string, r *http.Request) (map[string]any, *httptest.ResponseRecorder) {
		rec := httptest.NewRecorder()
		if r == nil {
			r = httptest.NewRequest("POST", "/", strings.NewReader(body))
		}
		return ReadBody(rec, r), rec
	}
	big := `{"text":"` + strings.Repeat("x", BodyLimit-11) + `"}`
	for body, want := range map[string]int{`{"a":1}`: 200, "": 200, big: 200, big + " ": 413, "[]": 400, "null": 400, "{": 400} {
		got, rec := read(body, nil)
		if want == 200 && (got == nil || rec.Body.Len() != 0) || want != 200 && (got != nil || rec.Code != want) {
			t.Errorf("%.20q: %v %d %s, want %d", body, got, rec.Code, rec.Body, want)
		}
	}
	if got, rec := read("", httptest.NewRequest("POST", "/", iotest.ErrReader(errors.New("cut")))); got != nil ||
		rec.Code != 400 || !strings.Contains(rec.Body.String(), "cut") {
		t.Errorf("an unreadable body: %v %d %s", got, rec.Code, rec.Body)
	}
	rec := httptest.NewRecorder()
	if raw := ReadBodyRaw(rec, httptest.NewRequest("POST", "/", strings.NewReader("[1]"))); string(raw) != "[1]" {
		t.Errorf("raw: %q", raw)
	}
}

// Answers: {ok: true} with out's fields, the error envelope with the status a refusal or herdr's code gives, and 500
// for what doesn't encode.
func TestAnswers(t *testing.T) {
	for _, c := range []struct {
		write  func(http.ResponseWriter)
		status int
		body   string
	}{
		{func(w http.ResponseWriter) { JSONOK(w, OKWith(struct{}{})) }, 200, `{"ok":true}`},
		{func(w http.ResponseWriter) { JSONOK(w, OKWith(struct{ ID string }{"a"})) }, 200, `{"ok":true,"ID":"a"}`},
		{func(w http.ResponseWriter) { JSONOK(w, OKWith(func() {})) }, 500, `{"error":{"code":"error","message":"encoding failed"}}`},
		{func(w http.ResponseWriter) { SendError(w, &model.LifecycleError{Status: 409, Code: "gone", Message: "m"}) }, 409, `{"error":{"code":"gone","message":"m"}}`},
		{func(w http.ResponseWriter) { SendError(w, &model.HerdrError{Code: "not_found", Message: "m"}) }, 404, `"code":"not_found"`},
		{func(w http.ResponseWriter) { SendError(w, &model.HerdrError{Code: "invalid_key", Message: "m"}) }, 400, `"code":"invalid_key"`},
		{func(w http.ResponseWriter) { SendError(w, &model.HerdrError{Code: "agent_blocked", Message: "m"}) }, 502, `"code":"agent_blocked"`},
		{func(w http.ResponseWriter) { HerdrFailure(w, errors.New("connection closed")) }, 502, `{"error":{"code":"error","message":"connection closed"}}`},
	} {
		rec := httptest.NewRecorder()
		c.write(rec)
		if rec.Code != c.status || !strings.Contains(rec.Body.String(), c.body) || rec.Header().Get("Content-Type") != "application/json" {
			t.Errorf("%d %s, want %d %s", rec.Code, rec.Body, c.status, c.body)
		}
	}
}

func TestDecodePathSegment(t *testing.T) {
	for seg, want := range map[string]string{"p1": "p1", "w0%3Ap1": "w0:p1", "%FF": "", "%zz": "", "a%20b": "a b"} {
		if got, ok := DecodePathSegment(seg); got != want || ok != (want != "") {
			t.Errorf("%q: %q %v", seg, got, ok)
		}
	}
}

func TestIsUpgrade(t *testing.T) {
	for _, c := range []struct {
		upgrade    string
		connection []string
		want       bool
	}{
		{"websocket", []string{"Upgrade"}, true},
		{"websocket", []string{"keep-alive, upgrade"}, true},
		{"websocket", []string{"keep-alive", "Upgrade"}, true},
		{"websocket", []string{"keep-alive"}, false},
		{"", []string{"Upgrade"}, false},
	} {
		r := httptest.NewRequest("GET", "/ws", nil)
		r.Header.Set("Upgrade", c.upgrade)
		for _, v := range c.connection {
			r.Header.Add("Connection", v)
		}
		if IsUpgrade(r) != c.want {
			t.Errorf("%+v: %v", c, !c.want)
		}
	}
}
