package herdr

// A pane as pane.get gives it, and how its live screen is read.

import (
	"encoding/json"
	"strings"

	"github.com/y011d4/herdr-yoicks/internal/model"
)

// PaneInfo is what the bridge reads of a pane.get answer. Decoding keeps the
// fields that have the expected type.
type PaneInfo struct {
	Agent  string `json:"agent"`
	Scroll *struct {
		MaxOffsetFromBottom *float64 `json:"max_offset_from_bottom"`
		ViewportRows        *float64 `json:"viewport_rows"`
	} `json:"scroll"`
	// the claude session identity and cwd, which locate the transcript
	AgentSession *struct {
		Value  any `json:"value"`
		Source any `json:"source"`
	} `json:"agent_session"`
	Cwd           string `json:"cwd"`
	ForegroundCwd string `json:"foreground_cwd"`
}

// GetPane is pane.get's answer for paneID (nil when it has no pane).
func GetPane(rpc model.Rpc, paneID string) (*PaneInfo, error) {
	raw, err := rpc("pane.get", map[string]any{"pane_id": paneID})
	if err != nil {
		return nil, err
	}
	var res struct {
		Pane *PaneInfo `json:"pane"`
	}
	json.Unmarshal(raw, &res)
	return res.Pane, nil
}

// ScreenRead makes a visible read (params) read the pane's live screen. herdr's
// visible is the desktop's viewport: scrolled up there (to read a long reply, say), it
// keeps returning that old text while a new prompt waits at the bottom, so the phone
// found no prompt at all. The bottom is read whatever the scroll, not only when
// pane.get says scrolled, which leaves no gap for a scroll between the two calls.
// Text: detection, herdr's own bottom screen. ANSI (detection has none): the bottom
// viewport_rows rows of recent. A recent *text* read for more rows than an idle
// alt-screen agent's screen makes herdr scroll the app to capture history, and the
// screen can shrink after pane.get; ANSI reads never do that. info nil (pane.get
// failed): an ANSI read is left as visible.
func ScreenRead(params map[string]any, info *PaneInfo) {
	if params["format"] != "ansi" {
		params["source"] = "detection"
		return
	}
	if info == nil || info.Scroll == nil || info.Scroll.ViewportRows == nil || *info.Scroll.ViewportRows < 1 {
		return
	}
	rows := *info.Scroll.ViewportRows
	params["source"] = "recent"
	if lines, ok := params["lines"].(int); !ok || float64(lines) > rows {
		params["lines"] = int(rows)
	}
}

// AppScroll is whether a pane should get forwarded SGR wheel events: it runs
// an agent, has no terminal scrollback (a full-screen alt-screen app keeps none),
// and actually paints most of the viewport. A normal pane whose output merely fits
// the screen has few filled rows and keeps local scrolling, so wheel bytes aren't
// injected as unexpected mouse sequences.
func AppScroll(p *PaneInfo, ansi string) bool {
	if p == nil || p.Agent == "" || p.Scroll == nil {
		return false
	}
	max, rows := p.Scroll.MaxOffsetFromBottom, p.Scroll.ViewportRows
	if max == nil || *max != 0 || rows == nil || *rows <= 0 {
		return false
	}
	nonEmpty := 0
	for _, l := range strings.Split(ansi, "\n") {
		if model.JSTrim(l) != "" {
			nonEmpty++
		}
	}
	return float64(nonEmpty) >= *rows*0.6
}
