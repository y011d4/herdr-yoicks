package bridge

// Orchestrators the plugin manages (config `orchestrators`). Each gets a dir,
// <data>/orchestrators/<name>/, which the plugin writes when the bridge starts and again
// before each start of it:
//
//	CLAUDE.md              imports rules.md, then local.md
//	rules.md               the rules bundled with the plugin (orchestrator/rules.md)
//	.claude/settings.json  agent view off (disableAgentView: no `claude agents`, --bg,
//	                       /background or its daemon, whose sessions have tools of their own)
//	local.md               this orchestrator's own rules — created once, never overwritten
//
// It runs as the bridge's own child (headless.go), its tools given on its command line, so the
// settings carry no permissions (the TUI orchestrators' yoicks allowlist went with them; the
// file is rewritten, so theirs goes too). (.claude/settings.local.json, which Claude Code also
// reads, is the user's.) It is started with its configured env (e.g. CLAUDE_CONFIG_DIR,
// picking its Claude account).

import (
	"encoding/json"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
)

const localTemplate = `<!-- This orchestrator's own rules: which repos it takes on, what language to answer in,
     anything else. yoicks never changes this file (CLAUDE.md and rules.md are
     rewritten each time it starts the orchestrator). -->
`

// orchestratorFiles is the plugin-written files of an orchestrator's dir (paths relative to it).
func orchestratorFiles(def OrchestratorDef, rules string) map[string]string {
	return map[string]string{
		"CLAUDE.md": `<!-- Written by yoicks each time it starts this orchestrator: edits here are lost.
     This orchestrator's own rules go in local.md. -->

# Orchestrator: ` + def.Label + `

@rules.md

@local.md
`,
		"rules.md":              rulesFor(rules, def.PRWatch),
		".claude/settings.json": "{\n  \"disableAgentView\": true\n}\n",
	}
}

// rulesFor is the bundled rules, with the parts written "<!-- pr-watch -->\n…<!-- /pr-watch -->\n"
// kept (their markers left out) when the PR watch is on, else left out whole.
func rulesFor(rules string, prWatch bool) string {
	const open, end = "<!-- pr-watch -->\n", "<!-- /pr-watch -->\n"
	for {
		i := strings.Index(rules, open)
		j := strings.Index(rules, end)
		if i < 0 || j < i {
			return rules
		}
		if prWatch {
			rules = rules[:i] + rules[i+len(open):j] + rules[j+len(end):]
		} else {
			rules = rules[:i] + rules[j+len(end):]
		}
	}
}

// ensureOrchestratorDir writes an orchestrator's dir (see the top of this file); local.md only
// when missing. rules is the bundled orchestrator/rules.md.
func ensureOrchestratorDir(def OrchestratorDef, rules string) error {
	err := mkdirIn(def.Dir, 0o777) // in its Home, which is there (prepareHomes): never one taken out
	if err == nil {
		err = mkdirIn(filepath.Join(def.Dir, ".claude"), 0o777)
	}
	if err != nil {
		return err
	}
	for rel, text := range orchestratorFiles(def, rules) {
		if err := os.WriteFile(filepath.Join(def.Dir, rel), []byte(text), 0o666); err != nil {
			return err
		}
	}
	// only when nothing is there, in one step: a save from the Rules sheet at the same moment is never written over
	f, err := os.OpenFile(filepath.Join(def.Dir, "local.md"), os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o666)
	if errors.Is(err, fs.ErrExist) {
		return nil
	} else if err != nil {
		return err
	}
	_, err = f.WriteString(localTemplate)
	if cerr := f.Close(); err == nil {
		err = cerr
	}
	return err
}

// agentInDir is the pane of a herdr agent running in dir or below ("" = none).
func agentInDir(rpc Rpc, dir string) (string, error) {
	raw, err := rpc("agent.list", nil)
	if err != nil {
		return "", err
	}
	var list struct {
		Agents []struct {
			PaneID string `json:"pane_id"`
			Cwd    string `json:"cwd"`
		} `json:"agents"`
	}
	json.Unmarshal(raw, &list)
	for _, a := range list.Agents {
		if a.Cwd == dir || strings.HasPrefix(a.Cwd, dir+"/") {
			return a.PaneID, nil
		}
	}
	return "", nil
}
