package worker

// A task given to an agent (agent.prompt), delivered only once the agent works on it: herdr can submit a prompt
// before Claude Code takes a submit (TakeUp).

import (
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/y011d4/herdr-yoicks/internal/model"
)

const (
	// how long to wait for a new agent to become interactive (herdr's own `agent
	// start` default timeout)
	ReadyTimeout = 30 * time.Second
	// a prompt herdr submitted that the agent never took up gets Enter again, up to
	// TakeUpTries times, each followed by a wait of TakeUpWait for it to work
	TakeUpTries = 4
	TakeUpWait  = 5 * time.Second
	// deliverTask's wait for a turn's end: past herdr's 5 s (after the submission) for the
	// prompt to show working, so a stall is told apart from a turn going on
	deliverWait = 8 * time.Second
	// Ctrl+U (0x15) kills to the start of the current composer line; repeating it
	// walks up and wipes a multi-line draft. Sent before a composed message so it
	// submits on its own instead of being concatenated with text the user had already
	// typed straight into the pane (which yoicks can't see). 30 covers any realistic
	// draft; it's a no-op once the composer is empty.
	composerClearKills = 30
)

// ComposerClear is the keys that empty a Claude Code composer (composerClearKills × Ctrl+U), sent raw (pane.send_text).
var ComposerClear = strings.Repeat("\u0015", composerClearKills)

// UntilSettled is the statuses a turn ends in, for herdr's waits.
var UntilSettled = []string{"done", "idle", "blocked"}

// deliverTask sends a new agent its first prompt. agent.prompt refuses an agent that
// is still launching (agent_not_ready), so wait until herdr reports it interactive.
func deliverTask(rpc model.Rpc, paneID, text string) bool {
	deadline := time.Now().Add(ReadyTimeout)
	for {
		raw, err := rpc("agent.get", map[string]any{"target": paneID})
		if err != nil {
			return false
		}
		agent := model.AgentFromResult(raw)
		if agent["interactive_ready"] == true {
			break
		}
		// blocked on a startup dialog: it won't become ready without the user
		if agent["agent_status"] == "blocked" || !time.Now().Before(deadline) {
			return false
		}
		time.Sleep(250 * time.Millisecond)
	}
	return PromptTaken(rpc, paneID, text)
}

// PromptTaken gives the agent in paneID text (agent.prompt): true once it works on it (TakeUp when it doesn't). For an
// agent that has run a while, herdr's interactive_ready is often null: deliverTask's wait is a new one's alone.
func PromptTaken(rpc model.Rpc, paneID, text string) bool {
	_, err := rpc("agent.prompt", map[string]any{"target": paneID, "text": text,
		"wait": map[string]any{"until": UntilSettled, "timeout_ms": deliverWait.Milliseconds()}})
	switch code := model.HerdrCode(err); {
	case err == nil, code == "timeout", code == "agent_not_running": // its turn ended, goes on past the wait, or it ended on it
		return true
	case code == "agent_prompt_stalled":
		err := TakeUp(rpc, paneID)
		return err == nil || err == ErrEnded
	}
	return false // refused, or herdr unreachable
}

// TakeUp presses Enter again on a prompt herdr submitted that the agent in pane never took
// up (agent_prompt_stalled: no working or blocked within 5 s). A Claude Code still starting
// up takes the pasted text into its input box and drops the Enter, and herdr can call it
// interactive_ready by then: its screen looked idle 3 s after its launch, while its
// SessionStart came 6–11 s after the submission (two workers started at once).
// nil once it works, or stops for an answer, or has ended a turn since the first look
// (completion_seq: one too quick for the wait to see); ErrEnded when the agent is gone after an
// Enter (it took /exit up). Enter goes only to an idle agent, never into a dialog (blocked, or
// unknown: a menu herdr knows no rule for). Given up, its input box is cleared (Ctrl+U, as
// before a phone's message), so the text doesn't join the next prompt, and the error says so.
func TakeUp(rpc model.Rpc, pane string) error {
	completions, presses := -1.0, 0
	for try := 0; ; try++ {
		raw, err := rpc("agent.get", map[string]any{"target": pane})
		if try > 0 && Gone(err) {
			return ErrEnded
		}
		if err != nil {
			return fmt.Errorf("it never started on the text (%s)", err)
		}
		a := model.AgentFromResult(raw)
		seq, _ := a["completion_seq"].(float64)
		if completions < 0 {
			completions = seq
		}
		if a["agent_status"] == "working" || a["agent_status"] == "blocked" || seq != completions {
			return nil
		}
		if try == TakeUpTries {
			break
		}
		if st := a["agent_status"]; st == "idle" || st == "done" {
			if _, err := rpc("agent.send_keys", map[string]any{"target": pane, "keys": []string{"enter"}}); err != nil {
				return fmt.Errorf("it never started on the text (%s)", err)
			}
			presses++
		}
		_, err = rpc("agent.wait", map[string]any{"target": pane, "until": []string{"working", "blocked"}, "timeout_ms": TakeUpWait.Milliseconds()})
		if err == nil {
			return nil
		}
		if Gone(err) {
			return ErrEnded
		}
		if model.HerdrCode(err) != "timeout" {
			return fmt.Errorf("it never started on the text (%s)", err)
		}
	}
	left := "its input box is cleared, so send it again"
	if _, err := rpc("pane.send_text", map[string]any{"pane_id": pane, "text": ComposerClear}); err != nil {
		left = "its input box may still hold the text (" + err.Error() + ")"
	}
	return fmt.Errorf("it never started on the text (Enter pressed again %d times); %s", presses, left)
}

// ErrEnded: the agent is no longer running after the prompt's submission (it took /exit up, or
// its pane closed). Delivered, with nothing to follow.
var ErrEnded = errors.New("no longer running")

// Gone is whether err is herdr saying the agent isn't there (any more): it ended, or
// its pane closed.
func Gone(err error) bool {
	code := model.HerdrCode(err)
	return code == "agent_not_running" || code == "agent_not_found" || code == "not_found"
}
