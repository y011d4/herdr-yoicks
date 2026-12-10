package notify

// An agent's change of status told: the WS agent_status message, and the optional ntfy POST.

import (
	"errors"
	"fmt"
	"log"
	"net/http"
	"net/url"
	"runtime/debug"
	"strings"
	"sync/atomic"
	"time"

	"github.com/y011d4/herdr-yoicks/internal/model"
)

// Logf is where the package logs.
var Logf = log.Printf

var ntfyErrorLogged atomic.Bool

var ntfyClient = &http.Client{Timeout: 300 * time.Second}

// StatusMessage is the WS agent_status message for a status transition.
func StatusMessage(change model.StatusChange, state *model.State) model.WsAgentStatusMessage {
	var workspaceLabel, tabLabel *string
outer:
	for _, ws := range state.Workspaces {
		for _, tab := range ws.Tabs {
			for _, pane := range tab.Panes {
				if pane.PaneID == change.PaneID {
					workspaceLabel, tabLabel = new(ws.Label), new(tab.Label)
					break outer
				}
			}
		}
	}
	// contract: agent is the display string, not the internal agent object
	var agent *string
	if a := change.Agent; a != nil {
		agent = a.DisplayName
		if agent == nil {
			agent = a.Name
		}
	}
	if strings.HasPrefix(change.PaneID, "hl:") { // a headless orchestrator: no pane, its label
		workspaceLabel = agent
	}
	return model.WsAgentStatusMessage{
		Type:           "agent_status",
		PaneID:         change.PaneID,
		Agent:          agent,
		From:           change.From,
		To:             change.To,
		WorkspaceLabel: workspaceLabel,
		TabLabel:       tabLabel,
	}
}

// AgentStatus posts an ntfy-style notification if notifyURL is set, for a
// change to blocked or done. Failures are logged once (until a success) and never
// crash the server. It waits for the POST, so run it in a goroutine.
func AgentStatus(change model.StatusChange, state *model.State, notifyURL *string) {
	defer recovered()
	if notifyURL == nil || *notifyURL == "" {
		return
	}
	if change.To != "blocked" && change.To != "done" {
		return
	}

	msg := StatusMessage(change, state)
	rawName := "agent"
	if a := change.Agent; a != nil && a.DisplayName != nil && *a.DisplayName != "" {
		rawName = *a.DisplayName
	} else if a != nil && a.Name != nil && *a.Name != "" {
		rawName = *a.Name
	}
	// HTTP header values must be ISO-8859-1: replace what isn't printable ASCII, one
	// ? per UTF-16 unit (an emoji is two).
	var agentName strings.Builder
	for _, r := range rawName {
		switch {
		case r >= 0x20 && r <= 0x7e:
			agentName.WriteRune(r)
		case r >= 0x10000:
			agentName.WriteString("??")
		default:
			agentName.WriteByte('?')
		}
	}
	title := agentName.String() + " -> " + change.To
	body := "pane " + change.PaneID
	if wl := msg.WorkspaceLabel; wl != nil && *wl != "" {
		label := *wl
		if tl := msg.TabLabel; tl != nil && *tl != "" { // a Desk has no tab
			label += "/" + *tl
		}
		body = label + " · " + body
	}
	Post(*notifyURL, title, body)
}

// Post posts one notification (title: printable ASCII). Failures are logged once
// (until a success); it waits for the POST, so run it in a goroutine.
func Post(notifyURL, title, body string) {
	defer recovered()
	err := func() error {
		req, err := http.NewRequest("POST", notifyURL, strings.NewReader(body))
		if err != nil {
			return err
		}
		req.Header.Set("Title", title)
		req.Header.Set("Content-Type", "text/plain")
		res, err := ntfyClient.Do(req)
		if err != nil {
			return err
		}
		res.Body.Close()
		// an HTTP 4xx/5xx from ntfy is no transport error, so check the status or a
		// broken notify_url would look healthy
		if res.StatusCode < 200 || res.StatusCode > 299 {
			return fmt.Errorf("ntfy responded %d", res.StatusCode)
		}
		return nil
	}()
	if err == nil {
		ntfyErrorLogged.Store(false)
		return
	}
	// leave the URL out: an ntfy topic in it is a secret
	var ue *url.Error
	if errors.As(err, &ue) {
		err = ue.Err
	}
	if !ntfyErrorLogged.Swap(true) {
		Logf("[notify] ntfy POST failed: %s", err)
	}
}

// recovered ends a panic in a notification's goroutine with a log line: a notification is never worth the bridge,
// whose end stops every Desk's turn.
func recovered() {
	if p := recover(); p != nil {
		Logf("[notify] panic: %v\n%s", p, debug.Stack())
	}
}
