package httpapi

import (
	"errors"
	"net/http/httptest"
	"strings"
	"testing"
	"testing/iotest"

	"github.com/y011d4/herdr-yoicks/internal/model"
)

func TestDecodePathSegment(t *testing.T) {
	for seg, want := range map[string]string{"p1": "p1", "w0%3Ap1": "w0:p1", "%FF": "", "%zz": "", "a%20b": "a b"} {
		if got, ok := DecodePathSegment(seg); got != want || ok != (want != "") {
			t.Errorf("%q: %q %v", seg, got, ok)
		}
	}
}

// Answers: {ok: true} with out's fields, 500 for what doesn't encode, and the error envelope with a refusal's status, or
// the one herdr's code gives.
func TestAnswers(t *testing.T) {
	check := func(rec *httptest.ResponseRecorder, status int, body string) {
		if rec.Code != status || !strings.Contains(rec.Body.String(), body) || rec.Header().Get("Content-Type") != "application/json" {
			t.Errorf("%d %s, want %d %s", rec.Code, rec.Body, status, body)
		}
	}
	for _, c := range []struct {
		out    any
		status int
		body   string
	}{{struct{}{}, 200, `{"ok":true}`}, {struct{ ID string }{"a"}, 200, `{"ok":true,"ID":"a"}`}, {func() {}, 500, `{"error":{"code":"error","message":"encoding failed"}}`}} {
		rec := httptest.NewRecorder()
		JSONOK(rec, OKWith(c.out))
		check(rec, c.status, c.body)
	}
	for _, c := range []struct {
		err    error
		status int
		body   string
	}{{&model.LifecycleError{Status: 409, Code: "gone", Message: "m"}, 409, `{"error":{"code":"gone","message":"m"}}`},
		{&model.HerdrError{Code: "not_found"}, 404, `"not_found"`}, {&model.HerdrError{Code: "invalid_key"}, 400, `"invalid_key"`},
		{&model.HerdrError{Code: "agent_blocked"}, 502, `"agent_blocked"`}, {errors.New("cut"), 502, `{"error":{"code":"error","message":"cut"}}`}} {
		rec := httptest.NewRecorder()
		SendError(rec, c.err)
		check(rec, c.status, c.body)
	}
}

func TestIsUpgrade(t *testing.T) {
	for _, c := range []struct {
		upgrade    string
		connection []string
		want       bool
	}{{"websocket", []string{"keep-alive, upgrade"}, true}, {"websocket", []string{"keep-alive", "Upgrade"}, true},
		{"websocket", []string{"keep-alive"}, false}, {"", []string{"Upgrade"}, false}} {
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

// A body: a JSON object up to its limit (empty: {}); too big, 413; unreadable or not an object, 400; answered once.
func TestReadBody(t *testing.T) {
	big := `{"text":"` + strings.Repeat("x", BodyLimit-11) + `"}`
	for body, want := range map[string]int{`{"a":1}`: 200, "": 200, big: 200, big + " ": 413, "[]": 400, "null": 400, "{": 400, "cut": 400} {
		rec, r := httptest.NewRecorder(), httptest.NewRequest("POST", "/", strings.NewReader(body))
		if body == "cut" {
			r = httptest.NewRequest("POST", "/", iotest.ErrReader(errors.New("cut")))
		}
		got := ReadBody(rec, r)
		if want == 200 && (got == nil || rec.Body.Len() != 0) || want != 200 && (got != nil || rec.Code != want) {
			t.Errorf("%.20q: %v %d %s, want %d", body, got, rec.Code, rec.Body, want)
		}
	}
	if raw := ReadBodyRaw(httptest.NewRecorder(), httptest.NewRequest("POST", "/", strings.NewReader("[1]"))); string(raw) != "[1]" {
		t.Errorf("raw: %q", raw)
	}
}
