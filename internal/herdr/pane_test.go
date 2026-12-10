package herdr

import (
	"encoding/json"
	"errors"
	"reflect"
	"strings"
	"testing"
)

func pane(t *testing.T, answer string) *PaneInfo {
	t.Helper()
	p, err := GetPane(func(method string, params map[string]any) (json.RawMessage, error) {
		if method != "pane.get" || params["pane_id"] != "p1" {
			t.Errorf("%s %v", method, params)
		}
		return json.RawMessage(answer), nil
	}, "p1")
	if err != nil {
		t.Fatal(err)
	}
	return p
}

// pane.get's answer read as far as its fields have the types expected; herdr's error is the error.
func TestGetPane(t *testing.T) {
	p := pane(t, `{"pane":{"agent":"claude","cwd":"/c","foreground_cwd":"/f","agent_session":{"value":"s1","source":"herdr:claude"},
		"scroll":{"max_offset_from_bottom":0,"viewport_rows":8}}}`)
	if p.Agent != "claude" || p.Cwd != "/c" || p.ForegroundCwd != "/f" || p.AgentSession.Value != "s1" || *p.Scroll.ViewportRows != 8 {
		t.Errorf("%+v", p)
	}
	if p := pane(t, `{}`); p != nil {
		t.Errorf("no pane: %+v", p)
	}
	if _, err := GetPane(func(string, map[string]any) (json.RawMessage, error) { return nil, errors.New("gone") }, "p1"); err == nil {
		t.Error("an error lost")
	}
}

// A visible read reads the live screen: text from detection; ANSI from recent, at most the viewport's rows, but where
// pane.get gave no rows.
func TestScreenRead(t *testing.T) {
	rows8 := pane(t, `{"pane":{"scroll":{"viewport_rows":8}}}`)
	for _, c := range []struct {
		params map[string]any
		info   *PaneInfo
		want   map[string]any
	}{
		{map[string]any{"format": "text", "source": "visible"}, rows8, map[string]any{"format": "text", "source": "detection"}},
		{map[string]any{"format": "ansi", "source": "visible"}, rows8, map[string]any{"format": "ansi", "source": "recent", "lines": 8}},
		{map[string]any{"format": "ansi", "source": "visible", "lines": 200}, rows8, map[string]any{"format": "ansi", "source": "recent", "lines": 8}},
		{map[string]any{"format": "ansi", "source": "visible", "lines": 3}, rows8, map[string]any{"format": "ansi", "source": "recent", "lines": 3}},
		{map[string]any{"format": "ansi", "source": "visible"}, nil, map[string]any{"format": "ansi", "source": "visible"}},
		{map[string]any{"format": "ansi", "source": "visible"}, pane(t, `{"pane":{"scroll":{"viewport_rows":0}}}`), map[string]any{"format": "ansi", "source": "visible"}},
	} {
		if ScreenRead(c.params, c.info); !reflect.DeepEqual(c.params, c.want) {
			t.Errorf("%v, want %v", c.params, c.want)
		}
	}
}

// Wheel events go to an agent's pane with no scrollback that paints most of its viewport.
func TestAppScroll(t *testing.T) {
	full := strings.Repeat("x\n", 5) + "\n\n\n"
	for _, c := range []struct {
		info, screen string
		want         bool
	}{
		{`{"pane":{"agent":"claude","scroll":{"max_offset_from_bottom":0,"viewport_rows":8}}}`, full, true},
		{`{"pane":{"agent":"claude","scroll":{"max_offset_from_bottom":0,"viewport_rows":8}}}`, "x\nx\n", false},
		{`{"pane":{"agent":"claude","scroll":{"max_offset_from_bottom":12,"viewport_rows":8}}}`, full, false},
		{`{"pane":{"agent":"claude","scroll":{"max_offset_from_bottom":0}}}`, full, false},
		{`{"pane":{"agent":"claude"}}`, full, false},
		{`{"pane":{"scroll":{"max_offset_from_bottom":0,"viewport_rows":8}}}`, full, false},
	} {
		if got := AppScroll(pane(t, c.info), c.screen); got != c.want {
			t.Errorf("%s %q: %v", c.info, c.screen, got)
		}
	}
}

func TestVersionText(t *testing.T) {
	if got := VersionText("0.9.5", verifiedProtocol); got != "herdr 0.9.5, protocol 22" {
		t.Error(got)
	}
	if got := VersionText("", 23); !strings.HasPrefix(got, "herdr (unknown version), protocol 23 (warning: only protocol 22 is verified") {
		t.Error(got)
	}
}
