package bridge

import (
	"encoding/json"
	"reflect"
	"testing"
)

// The lines as herdr 0.9.5 reads Claude Code 2.1.322's screen (ANSI: \r\n line ends, an NBSP
// after ❯; text: the same, its blanks trimmed).
func TestDropPromptGhost(t *testing.T) {
	const (
		rule   = "\x1b[0m\x1b[38;2;136;136;136m────────────────\r\n"
		status = "\x1b[0m\x1b[38;2;136;136;136m────────────────\r\n  \x1b[0m\x1b[2m\x1b[38;2;153;153;153mbranch:\x1b[0m\x1b[38;5;6mmain\x1b[0m\r\n"
		// a past message of the user's: ❯ on a grey background, under a blank line
		past     = "\r\n\x1b[0m\x1b[38;2;153;153;153m\x1b[48;2;55;55;55m❯\u00a0\x1b[0m\x1b[2mrun the tests\x1b[0m\r\n"
		pastText = "\n❯\u00a0run the tests\n"
	)
	for _, c := range []struct{ name, text, ansi, want string }{
		{"a suggestion goes",
			"● Done.\n────\n❯\u00a0fix it and open a PR\n────\n  branch:main",
			"● Done.\r\n" + rule + "❯\u00a0\x1b[0m\x1b[2mfix it and open a PR\x1b[0m\r\n" + status,
			"● Done.\n────\n❯\n────\n  branch:main"},
		{"typed text stays, its cursor too",
			"────\n❯\u00a0fix it\n────",
			rule + "❯\u00a0fix it\x1b[7m \x1b[0m\r\n" + status,
			"────\n❯\u00a0fix it\n────"},
		{"an empty input line",
			"────\n❯\n────",
			rule + "❯\u00a0\x1b[0m\x1b[7m \x1b[0m\r\n" + status,
			"────\n❯\n────"},
		{"a completion after typed text goes, the text stays",
			"────\n❯\u00a0/compact\n────",
			rule + "❯\u00a0/com\x1b[2mpact\x1b[22m\r\n" + status,
			"────\n❯\u00a0/com\n────"},
		{"typed text after something dim stays",
			"────\n❯\u00a0a b\n────",
			rule + "❯\u00a0\x1b[2ma\x1b[0m b\r\n" + status,
			"────\n❯\u00a0a b\n────"},
		{"a color's 2 isn't dim, bold off (22) ends dim, a colon color keeps it",
			"────\n❯\u00a0x y z\n────",
			rule + "❯\u00a0\x1b[38;2;2;2;2mx \x1b[2;22my\x1b[2;38:2::1:2:3m z\x1b[0m\r\n" + status,
			"────\n❯\u00a0x y\n────"},
		{"a past message's ❯, not under a rule, stays, dim or not",
			pastText + "  branch:main",
			past + "  \x1b[2mbranch:\x1b[0mmain\r\n",
			pastText + "  branch:main"},
		{"dim text elsewhere stays",
			"  branch:main",
			"  \x1b[2mbranch:\x1b[0mmain\r\n",
			"  branch:main"},
		{"the line isn't in text (read apart): text as is",
			"────\n❯\u00a0something else\n────",
			rule + "❯\u00a0\x1b[2mfix it\x1b[0m\r\n" + status,
			"────\n❯\u00a0something else\n────"},
		{"only the input line, the last one equal to it",
			"❯\u00a0fix it\n────\n❯\u00a0fix it  \n────",
			rule + "❯\u00a0\x1b[2mfix it\x1b[0m\r\n" + status,
			"❯\u00a0fix it\n────\n❯\n────"},
		{"a past message equal to the ghost, the input line not in text (scrolled up, or read apart), stays",
			"● Done.\n\n❯\u00a0fix it\n\n● Fixed.",
			rule + "❯\u00a0\x1b[2mfix it\x1b[0m\r\n" + status,
			"● Done.\n\n❯\u00a0fix it\n\n● Fixed."},
	} {
		if got := dropPromptGhost(c.text, c.ansi); got != c.want {
			t.Errorf("%s:\n got %q\nwant %q", c.name, got, c.want)
		}
	}
}

func TestGhostFree(t *testing.T) {
	var asked []map[string]any
	rpc := func(method string, params map[string]any) (json.RawMessage, error) {
		asked = append(asked, params)
		return json.RawMessage(`{"type":"pane_read","read":{"text":"\u001b[0m\u001b[38;2;136;136;136m────\r\n❯ \u001b[2mfix it\u001b[0m\r\n"}}`), nil
	}
	if got := ghostFree(rpc, "p1", "no prompt here"); got != "no prompt here" || len(asked) != 0 {
		t.Errorf("a screen without ❯ needs no ANSI read: %q, %v", got, asked)
	}
	if got := ghostFree(rpc, "p1", "────\n❯ fix it"); got != "────\n❯" {
		t.Errorf("got %q", got)
	}
	if want := []map[string]any{{"pane_id": "p1", "source": "recent", "lines": ghostReadLines, "format": "ansi"}}; !reflect.DeepEqual(asked, want) {
		t.Errorf("asked %v, want %v", asked, want)
	}
}
