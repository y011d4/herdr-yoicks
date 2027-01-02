package model

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"regexp"
	"strconv"
	"strings"
	"testing"
	"time"
)

func TestJSStrings(t *testing.T) {
	for _, c := range []struct {
		s    string
		n    int
		want string
	}{
		{"hello", 3, "hel"},
		{"日本語です", 2, "日本"},
		{"a😀b", 2, "a"}, // the emoji is two units: never split
		{"a😀b", 3, "a😀"},
		{"short", 10, "short"},
	} {
		if got := JSSlice(c.s, c.n); got != c.want {
			t.Errorf("JSSlice(%q, %d) = %q, want %q", c.s, c.n, got, c.want)
		}
	}
	checkEq(t, JSLen("a😀日"), 4)
	if !regexp.MustCompile(`^[` + JSSpace + `]+$`).MatchString("\u3000\u00a0 \t\ufeff") {
		t.Error("JSSpace should match ideographic, no-break and BOM spaces")
	}
	checkEq(t, JSTrim("\ufeff\u3000 a b\u00a0\n"), "a b")
	checkEq(t, JSTrim("\u0085a\u0085"), "\u0085a\u0085") // NEL isn't JavaScript white space
	checkEq(t, JSTrimEnd(" a \u2028"), " a")
	for s, want := range map[string]int{"42": 42, " -7px": -7, "+3": 3, "\u30001": 1, "": -1, "x1": -1, "99999999999999999999": -1} {
		checkEq(t, JSParseInt(s), want)
	}
	checkEq(t, OneLine(" a\tb\x00\n\n c\u3000"), "a b c")
	checkEq(t, ASCIILower("ÄBc"), "Äbc")
	cut, ok := TruncateUnits("a😀b", 2)
	checkEq(t, cut+" "+strconv.FormatBool(ok), "a true")
	cut, ok = TruncateUnits("ab", 2)
	checkEq(t, cut+" "+strconv.FormatBool(ok), "ab false")
	checkEq(t, StripANSI("\x1b[2mdim\x1b[22m \x1b]8;;https://a.b\x07link\x1b]8;;\x1b\\"), "dim link")
}

// JavaScript truthiness of what JSON.parse (json.Number) and encoding/json (float64) decode.
func TestJSTruthy(t *testing.T) {
	for _, c := range []struct {
		v    any
		want bool
	}{
		{nil, false}, {false, false}, {true, true}, {"", false}, {"0", true},
		{json.Number("0"), false}, {json.Number("-0.0"), false}, {json.Number("1e400"), true},
		{0.0, false}, {math.NaN(), false}, {2.0, true}, {[]any{}, true}, {map[string]any{}, true},
	} {
		if got := JSTruthy(c.v); got != c.want {
			t.Errorf("JSTruthy(%#v) = %v", c.v, got)
		}
	}
}

func TestSmallHelpers(t *testing.T) {
	checkEq(t, Strp(""), nil)
	checkEq(t, *Strp("x"), "x")
	checkEq(t, FirstNonEmpty("", "a", "b"), "a")
	checkEq(t, FirstNonEmpty(), "")
	checkEq(t, HerdrCode(&HerdrError{Code: "agent_pane_busy", Message: "busy"}), "agent_pane_busy")
	checkEq(t, HerdrCode(errors.New("agent_pane_busy")), "")
	checkEq(t, (&HerdrError{Code: "c", Message: "busy"}).Error(), "busy")
	checkEq(t, (&LifecycleError{Status: 400, Code: "c", Message: "bad"}).Error(), "bad")
	checkEq(t, StatusOf(nil), "unknown")
	checkEq(t, StatusOf(&AgentInfo{}), "unknown")
	if ms := NowMs(); ms < time.Now().Add(-time.Minute).UnixMilli() || ms > time.Now().UnixMilli() {
		t.Errorf("NowMs = %d", ms)
	}
	s := CreateState(RawSnapshot{}, 0, nil)
	checkEq(t, s.WithConnected(false).Connected, false)
	checkEq(t, s.Connected, true)
	b, _ := MarshalRaw("<a&b>")
	checkEq(t, string(b), `"<a&b>"`) // as JSON.stringify writes it
	// io.Copy takes a writer's ReadFrom over its Write (exec.Cmd's copy of a pipe): the cap holds there too
	out := &CappedBuffer{Max: 4}
	if n, err := out.Write([]byte("12")); n != 2 || err != nil {
		t.Errorf("within the cap: %d %v", n, err)
	}
	if _, err := io.Copy(out, struct{ io.Reader }{strings.NewReader("345")}); err == nil || out.Len() > 4 {
		t.Errorf("err %v, kept %q", err, out.String())
	}
	checkEq(t, Clip("a\u001b[31mb", 10), "a [31mb") // a control character is a space
	checkEq(t, Clip("😀😀😀", 2), "😀…")                // never half a surrogate pair
	checkEq(t, AgentName.MatchString("w-a_1") && !AgentName.MatchString("W-a"), true)
	checkEq(t, ChildSysProcAttr().Setpgid, true)
	tail := &TailWriter{}
	fmt.Fprint(tail, "a\nb ")
	checkEq(t, tail.Lines(), "a\nb")
	fmt.Fprintf(tail, "%s\xff end \n", strings.Repeat("x", 3000))
	checkEq(t, tail.String(), strings.Repeat("x", 2041)+" end") // the last 2048 bytes, valid UTF-8, trimmed
	checkEq(t, tail.Lines(), "")                                // none of them a whole line
	fmt.Fprint(tail, "b\n")
	checkEq(t, tail.Lines(), "b")
}

// What a loosely typed JSON input field reads as, String(v) in JavaScript: a null apart from a missing key.
func TestJSString(t *testing.T) {
	in := map[string]any{"null": nil, "s": "x"}
	for v, want := range map[any]string{"missing": "undefined", "null": "null", "s": "x"} {
		checkEq(t, JSString(JSField(in, v.(string))), want)
	}
	for _, c := range []struct {
		v    any
		want string
	}{{true, "true"}, {1.5, "1.5"}, {[]any{"a", nil, 2.0, []any{"b"}}, "a,,2,b"}, {map[string]any{}, "[object Object]"}} {
		checkEq(t, JSString(c.v), c.want)
	}
}

// The part of a herdr answer its callers read: result.agent when it is an object, a pane.read's text.
func TestHerdrResults(t *testing.T) {
	checkEq(t, AgentFromResult(json.RawMessage(`{"agent":{"pane_id":"p1"}}`))["pane_id"], any("p1"))
	for _, raw := range []string{`{"agent":"p1"}`, `{"agent":null}`, `{}`, `nope`} {
		checkEq(t, AgentFromResult(json.RawMessage(raw)) == nil, true)
	}
	for raw, want := range map[string]any{`{"type":"pane_read","read":{"text":"hi"}}`: "hi", `{"text":"flat"}`: "flat", `{"read":null}`: nil, `nope`: nil} {
		checkEq(t, PaneReadText(json.RawMessage(raw)), want)
	}
}

func TestLabelOr(t *testing.T) {
	for raw, want := range map[string]string{``: "def", `null`: "def", `"x"`: "x", `3`: "3", `1.5`: "1.5", `{}`: "{}"} {
		checkEq(t, RawTab{Label: json.RawMessage(raw)}.LabelOr("def"), want)
	}
}

// A timeline item marshals to exactly the fields of its kind.
func TestTimelineItemJSON(t *testing.T) {
	ts, id := int64(5), "tu1"
	for _, c := range []struct {
		item TimelineItem
		want string
	}{
		{TimelineItem{Kind: "thinking", Text: "t", Truncated: true, ID: "x"},
			`{"kind":"thinking","text":"t","truncated":true,"sidechain":false,"ts":null}`},
		{TimelineItem{Kind: "tool_use", ID: id, Name: "Bash", Summary: "ls", Text: "x", TS: &ts},
			`{"kind":"tool_use","id":"tu1","name":"Bash","summary":"ls","todos":null,"ask":null,"sidechain":false,"ts":5}`},
		{TimelineItem{Kind: "tool_result", ForID: &id, Text: "<out>", IsError: true},
			`{"kind":"tool_result","forId":"tu1","text":"<out>","truncated":false,"isError":true,"sidechain":false,"ts":null}`},
		{TimelineItem{Kind: "user", Text: "hi", Images: []string{"data:x"}, ID: "u1", Sidechain: true},
			`{"kind":"user","text":"hi","images":["data:x"],"id":"u1","sidechain":true,"ts":null}`},
		{TimelineItem{Kind: "assistant", Text: "a", Name: "x"}, `{"kind":"assistant","text":"a","sidechain":false,"ts":null}`},
	} {
		b, _ := MarshalRaw(c.item)
		checkEq(t, string(b), c.want)
	}
}
