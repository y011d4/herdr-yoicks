package httpapi

// The API's JSON: its answers, its error envelope, and the request bodies and path segments it reads.

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"strings"
	"unicode/utf8"

	"github.com/y011d4/herdr-yoicks/internal/model"
)

// BodyLimit is a request body's size limit, but where a route sets its own.
const BodyLimit = 64 * 1024

func WriteJSON(w http.ResponseWriter, status int, body any) {
	b, err := model.MarshalRaw(body)
	if err != nil {
		status, b = http.StatusInternalServerError, []byte(`{"error":{"code":"error","message":"encoding failed"}}`)
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	w.Write(b)
}

func JSONOK(w http.ResponseWriter, body any) { WriteJSON(w, http.StatusOK, body) }

// ErrorBody is the error envelope.
type ErrorBody struct {
	Error struct {
		Code    string `json:"code"`
		Message string `json:"message"`
	} `json:"error"`
}

func JSONError(w http.ResponseWriter, status int, code, message string) {
	var b ErrorBody
	b.Error.Code, b.Error.Message = code, message
	WriteJSON(w, status, b)
}

// mapHerdrError is the HTTP status for a herdr RPC error. herdr answers an unsupported
// key name in pane.send_input with a clean error (not a dropped connection): a client
// error, not a 502.
func mapHerdrError(err error) int {
	switch model.HerdrCode(err) {
	case "not_found":
		return http.StatusNotFound
	case "invalid_params", "invalid_request", "invalid_key":
		return http.StatusBadRequest
	}
	return http.StatusBadGateway
}

// HerdrFailure answers a herdr RPC error (or a transport one).
func HerdrFailure(w http.ResponseWriter, err error) {
	JSONError(w, mapHerdrError(err), model.FirstNonEmpty(model.HerdrCode(err), "error"), err.Error())
}

// SendError answers a caught error: a LifecycleError carries its own status and code
// (validation, no profile); anything else is a herdr RPC error.
func SendError(w http.ResponseWriter, err error) {
	var le *model.LifecycleError
	if errors.As(err, &le) {
		JSONError(w, le.Status, le.Code, le.Message)
		return
	}
	HerdrFailure(w, err)
}

// OKWith is {ok: true, ...out}, out being a struct.
func OKWith(out any) json.Marshaler { return okResponse{out} }

type okResponse struct{ out any }

func (o okResponse) MarshalJSON() ([]byte, error) {
	b, err := model.MarshalRaw(o.out)
	if err != nil {
		return nil, err
	}
	if string(b) == "{}" {
		return []byte(`{"ok":true}`), nil
	}
	return append([]byte(`{"ok":true,`), b[1:]...), nil
}

// DecodePathSegment is decodeURIComponent: false on a malformed escape or one that
// isn't UTF-8, so the route answers a clean 400.
func DecodePathSegment(seg string) (string, bool) {
	s, err := url.PathUnescape(seg)
	if err != nil || !utf8.ValidString(s) {
		return "", false
	}
	return s, true
}

// ReadBody reads a JSON object body of at most BodyLimit. On failure it has answered
// (413 too large, else 400) and returns nil.
func ReadBody(w http.ResponseWriter, r *http.Request) map[string]any {
	return ReadBodyMax(w, r, BodyLimit)
}

// ReadBodyRaw is a body of at most BodyLimit as sent, for a handler that decodes it itself (an
// empty one is `{}`). On failure it has answered and returns nil.
func ReadBodyRaw(w http.ResponseWriter, r *http.Request) []byte {
	return ReadBodyBytes(w, r, BodyLimit)
}

// ReadBodyBytes reads a body of at most limit bytes; an empty one is `{}`. On failure it has
// answered (413 too large, else 400) and returns nil.
func ReadBodyBytes(w http.ResponseWriter, r *http.Request, limit int64) []byte {
	data, err := io.ReadAll(http.MaxBytesReader(w, r.Body, limit))
	if err != nil {
		var tooBig *http.MaxBytesError
		if errors.As(err, &tooBig) {
			JSONError(w, http.StatusRequestEntityTooLarge, "bad_request", "request body too large")
		} else {
			JSONError(w, http.StatusBadRequest, "bad_request", err.Error())
		}
		return nil
	}
	if len(data) == 0 {
		return []byte("{}")
	}
	return data
}

// ReadBodyMax is ReadBody with its own size limit. A non-object (null, an array, a primitive) is
// refused too, so handlers can read fields without checking.
func ReadBodyMax(w http.ResponseWriter, r *http.Request, limit int64) map[string]any {
	data := ReadBodyBytes(w, r, limit)
	if data == nil {
		return nil
	}
	var body map[string]any
	if json.Unmarshal(data, &body) != nil || body == nil {
		JSONError(w, http.StatusBadRequest, "bad_request", "invalid JSON body")
		return nil
	}
	return body
}

// IsUpgrade is whether the request asks for an upgrade: an Upgrade header with a
// Connection header that lists it.
func IsUpgrade(r *http.Request) bool {
	if r.Header.Get("Upgrade") == "" {
		return false
	}
	for _, v := range r.Header.Values("Connection") {
		for _, tok := range strings.Split(v, ",") {
			if strings.EqualFold(strings.TrimSpace(tok), "upgrade") {
				return true
			}
		}
	}
	return false
}
