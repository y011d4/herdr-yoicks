package desk

// An orchestrator's cwd, its Desk's <data>/desks/<name>/orchestrator/, which the plugin writes when the bridge starts and
// again before each start of it:
//
//	CLAUDE.md              imports rules.md, then local.md
//	rules.md               the rules bundled with the plugin (orchestrator/rules.md; empty for a Desk with tools of its own)
//	.claude/settings.json  agent view off (disableAgentView: no `claude agents`, --bg,
//	                       /background or its daemon, whose sessions have tools of their own)
//	local.md               this orchestrator's own rules — created once, never overwritten
//
// It runs as the bridge's own child, its tools given on its command line, so the settings carry no permissions: the file
// is written with disableAgentView alone. (.claude/settings.local.json, which Claude Code also reads, is the user's.) It
// is started with its configured env (e.g. CLAUDE_CONFIG_DIR, picking its Claude account).

import (
	"errors"
	"io/fs"
	"os"
	"path/filepath"

	"github.com/y011d4/herdr-yoicks/internal/fsx"
)

const localTemplate = `<!-- This orchestrator's own rules: which repos it takes on, what language to answer in,
     anything else. yoicks never changes this file (CLAUDE.md and rules.md are
     rewritten each time it starts the orchestrator). -->
`

// bundled is the bundled rules (orchestrator/rules.md) as def gets them: none for one with tools of its own, as they tell
// how to work through yoicks' tools, which it doesn't have.
func (d OrchestratorDef) bundled(rules string) string {
	if len(d.Tools) > 0 {
		return ""
	}
	return rules
}

// orchestratorFiles is the plugin-written files of an orchestrator's dir (paths relative to it).
func orchestratorFiles(def OrchestratorDef, rules string) map[string]string {
	return map[string]string{
		"CLAUDE.md": `<!-- Written by yoicks each time it starts this orchestrator: edits here are lost.
     This orchestrator's own rules go in local.md. -->

# Orchestrator: ` + def.Label + `

@rules.md

@local.md
`,
		"rules.md":              def.bundled(rules),
		".claude/settings.json": "{\n  \"disableAgentView\": true\n}\n",
	}
}

// EnsureDir writes an orchestrator's dir (see the top of this file); local.md only when missing. rules is the bundled
// orchestrator/rules.md.
func EnsureDir(def OrchestratorDef, rules string) error {
	err := fsx.MkdirIn(def.Dir) // in its Desk, which is there (Prepare): never one taken out
	if err == nil {
		err = fsx.MkdirIn(filepath.Join(def.Dir, ".claude"))
	}
	if err != nil {
		return err
	}
	for rel, text := range orchestratorFiles(def, rules) {
		// 0600 through a temp file and a rename: a link in its place is replaced, never written through
		if err := fsx.WritePrivate(filepath.Join(def.Dir, rel), []byte(text)); err != nil {
			return err
		}
	}
	// only when nothing is there, in one step: a save from the Rules sheet at the same moment is never written over
	f, err := os.OpenFile(filepath.Join(def.Dir, "local.md"), os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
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
