package worker

import (
	"encoding/json"
	"testing"
)

func TestGhostFree(t *testing.T) {
	var asked []obj
	rpc := func(method string, params map[string]any) (json.RawMessage, error) {
		asked = append(asked, params)
		return json.RawMessage(`{"type":"pane_read","read":{"text":"\u001b[0m\u001b[38;2;136;136;136m────\r\n❯ \u001b[2mfix it\u001b[0m\r\n"}}`), nil
	}
	eq(t, "a screen without ❯ needs no ANSI read", []any{GhostFree(rpc, "p1", "no prompt here"), len(asked)}, []any{"no prompt here", 0})
	eq(t, "the suggestion dropped", GhostFree(rpc, "p1", "────\n❯ fix it"), "────\n❯")
	eq(t, "the read", asked, []obj{{"pane_id": "p1", "source": "recent", "lines": ghostReadLines, "format": "ansi"}})
}
