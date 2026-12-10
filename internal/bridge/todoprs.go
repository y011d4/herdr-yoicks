package bridge

// `yoicks todo-status <desk>`, a schedule's check of a Desk's to-do list (internal/todo's StatusLines): its Desk found
// among config.json's, and herdr asked which of its workers still run, under the Desk's account.

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"slices"

	"github.com/y011d4/herdr-yoicks/internal/account"
	"github.com/y011d4/herdr-yoicks/internal/desk"
	"github.com/y011d4/herdr-yoicks/internal/model"
	"github.com/y011d4/herdr-yoicks/internal/todo"
	"github.com/y011d4/herdr-yoicks/internal/worker"
)

// runningAgents is which of names an agent of account runs under now (herdr's agent.list, and the account of each
// pane so named: another account's agent of the same name isn't the item's worker). One whose account can't be told (its
// shell in the foreground for a moment, no /proc on macOS) counts as running: never ENDED for what wasn't seen.
func runningAgents(rpc model.Rpc, acct string, names []string) (map[string]bool, error) {
	raw, err := rpc("agent.list", nil)
	if err != nil {
		return nil, errors.New("herdr unreachable: " + err.Error())
	}
	var list struct {
		Agents []worker.OverviewAgent `json:"agents"`
	}
	json.Unmarshal(raw, &list)
	running := map[string]bool{}
	for _, a := range list.Agents {
		if running[a.Name] || !slices.Contains(names, a.Name) {
			continue
		}
		theirs, err := account.OfPane(rpc, a.PaneID)
		if err != nil { // never ENDED for an agent herdr couldn't tell about
			return nil, errors.New("herdr unreachable: " + err.Error())
		}
		running[a.Name] = theirs == acct || theirs == ""
	}
	return running, nil
}

// todoStatusLines is todo-status' answer for the Desk name (one of desks, config.json's): ask is gh's lookup, running herdr's (by
// the Desk's account, its env's CLAUDE_CONFIG_DIR as its child runs under).
func todoStatusLines(name string, desks []desk.OrchestratorDef, ask func(context.Context, []string) (map[string]todo.PRInfo, error),
	running func(account string, names []string) (map[string]bool, error)) ([]string, error) {
	at := slices.IndexFunc(desks, func(d desk.OrchestratorDef) bool { return d.Name == name })
	if at < 0 {
		return nil, fmt.Errorf("no Desk named %s (no desk.json in its desks/ dir)", name)
	}
	d := desks[at]
	return todo.StatusLines(d.StateFile("todos.json"), account.ForConfigDir(d.Env["CLAUDE_CONFIG_DIR"], ""), ask, running)
}

// deskCheck runs a check of a Desk's to-do list as `yoicks <name> <desk>`, its lines on stdout.
func (c cli) deskCheck(name string, lines func(string, []desk.OrchestratorDef) ([]string, error)) int {
	if c.arg(0) == "" || c.arg(1) != "" {
		fmt.Fprintln(os.Stderr, "usage: yoicks "+name+" <desk>")
		return 2
	}
	out, err := lines(c.arg(0), desk.ConfigFrom(readConfig()).Orchestrators) // by hand too: herdr's config dir
	if err != nil {
		fmt.Fprintln(os.Stderr, "yoicks "+name+": "+err.Error())
		return 1
	}
	for _, l := range out {
		fmt.Println(l)
	}
	return 0
}

func (c cli) todoStatus() int {
	return c.deskCheck("todo-status", func(name string, desks []desk.OrchestratorDef) ([]string, error) {
		return todoStatusLines(name, desks, todo.GHPRStates, func(account string, names []string) (map[string]bool, error) {
			return runningAgents(rpc5s, account, names)
		})
	})
}
