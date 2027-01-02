package desk

import (
	"bytes"
	"encoding/json"
	"flag"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

var update = flag.Bool("update", false, "rewrite testdata/orchestrator-golden")

// An orchestrator's files must not change by a byte unless meant to: a changed rules.md changes what the running
// orchestrators get on their next start. rules.md is the bundled one, as every Desk gets it, settings.json:
// disableAgentView (no permissions: its tools are on its command line); rewrite them (go test -run TestOrchestratorGolden
// -update) only for an intended change.
func TestOrchestratorGolden(t *testing.T) {
	root := filepath.Join("..", "..")
	rules, err := os.ReadFile(filepath.Join(root, "orchestrator", "rules.md"))
	if err != nil {
		t.Fatal(err)
	}
	def := OrchestratorDef{Name: "personal", Label: "Personal", Dir: "/home/u/.local/share/herdr-yoicks/orchestrators/personal",
		Env: map[string]string{}}
	files := orchestratorFiles(def, string(rules))
	var settings map[string]any
	if len(files) != 3 || json.Unmarshal([]byte(files[".claude/settings.json"]), &settings) != nil || len(settings) != 1 ||
		// a resumed session reads the rules as they are at its start (checked live with Claude Code 2.1.322); a PR not ready
		// to merge leaves the to-do list until it is
		!strings.Contains(files["rules.md"], "agent_prompt") || strings.Contains(files["rules.md"], "{{yoicks}}") || strings.Contains(files["rules.md"], "pr-watch -->") ||
		!strings.Contains(files["rules.md"], "A PR's item is for merging it now.") {
		t.Fatalf("files %v", files)
	}
	// one with tools of its own isn't told how to work with yoicks', which it doesn't have
	def.Tools = []string{"mcp__shell__run"}
	if own := orchestratorFiles(def, string(rules)); own["rules.md"] != "" || own["CLAUDE.md"] != files["CLAUDE.md"] {
		t.Errorf("with tools of its own: %v", own)
	}
	for rel, got := range files {
		path := filepath.Join(root, "testdata", "orchestrator-golden", filepath.Base(rel))
		if *update {
			if err := os.WriteFile(path, []byte(got), 0o644); err != nil {
				t.Fatal(err)
			}
			continue
		}
		want, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		if !bytes.Equal(want, []byte(got)) {
			t.Errorf("%s differs from %s", rel, path)
		}
	}
}

// The dir holds CLAUDE.md, rules.md, .claude/settings.json and local.md: local.md is created once and never written
// over (nor through a link to nothing: the user's too), and a settings.json already there (with permissions, say) is
// replaced, the user's settings.local.json left alone.
func TestEnsureDir(t *testing.T) {
	def := OrchestratorDef{Name: "h1", Label: "H1", Dir: filepath.Join(t.TempDir(), "h1")}
	stale, mine := filepath.Join(def.Dir, ".claude", "settings.json"), filepath.Join(def.Dir, ".claude", "settings.local.json")
	local := filepath.Join(def.Dir, "local.md")
	os.MkdirAll(filepath.Dir(stale), 0o777)
	os.WriteFile(stale, []byte(`{"permissions":{"allow":["Bash(yoicks overview)"]}}`), 0o666)
	os.WriteFile(mine, []byte(`{"model":"haiku"}`), 0o666)
	if err := EnsureDir(def, "rules"); err != nil {
		t.Fatal(err)
	}
	if b, _ := os.ReadFile(local); string(b) != localTemplate {
		t.Fatalf("the first time: %q", b)
	}
	if b, _ := os.ReadFile(filepath.Join(def.Dir, "rules.md")); string(b) != "rules" {
		t.Errorf("rules.md: %q", b)
	}
	if b, _ := os.ReadFile(stale); strings.Contains(string(b), "permissions") || !strings.Contains(string(b), "disableAgentView") {
		t.Errorf("settings.json %s", b)
	}
	if b, _ := os.ReadFile(mine); string(b) != `{"model":"haiku"}` {
		t.Errorf("the user's settings.local.json: %s", b)
	}
	if md, _ := os.ReadFile(filepath.Join(def.Dir, "CLAUDE.md")); !strings.Contains(string(md), "# Orchestrator: H1") ||
		!(strings.Index(string(md), "@rules.md") < strings.Index(string(md), "@local.md")) {
		t.Errorf("CLAUDE.md names the orchestrator and imports the rules, then local.md: %q", md)
	}
	os.WriteFile(local, []byte("mine\n"), 0o644)
	if err := EnsureDir(def, "rules"); err != nil {
		t.Fatal(err)
	}
	if b, _ := os.ReadFile(local); string(b) != "mine\n" {
		t.Errorf("the user's local.md was written over: %q", b)
	}
	os.Remove(local)
	os.Symlink(filepath.Join(def.Dir, "elsewhere.md"), local)
	if err := EnsureDir(def, "rules"); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(def.Dir, "elsewhere.md")); err == nil {
		t.Error("the template was written through a dangling link")
	}
	// owner-only, a looser dir there before made so; a link in a written file's place is replaced, never written through
	os.Remove(local)
	os.Chmod(def.Dir, 0o755)
	os.Chmod(filepath.Dir(stale), 0o755)
	outside := filepath.Join(t.TempDir(), "outside.md")
	os.WriteFile(outside, []byte("theirs\n"), 0o644)
	os.Remove(filepath.Join(def.Dir, "CLAUDE.md"))
	os.Symlink(outside, filepath.Join(def.Dir, "CLAUDE.md"))
	if err := EnsureDir(def, "rules"); err != nil {
		t.Fatal(err)
	}
	if b, _ := os.ReadFile(outside); string(b) != "theirs\n" {
		t.Errorf("written through a link: %q", b)
	}
	for path, want := range map[string]os.FileMode{def.Dir: 0o700, filepath.Dir(stale): 0o700, stale: 0o600, local: 0o600,
		filepath.Join(def.Dir, "CLAUDE.md"): 0o600, filepath.Join(def.Dir, "rules.md"): 0o600} {
		if info, err := os.Lstat(path); err != nil {
			t.Error(err)
		} else if m := info.Mode(); m.Perm() != want || m.Type()&^os.ModeDir != 0 {
			t.Errorf("%s: %v, want %o", path, m, want)
		}
	}
	// its Desk gone (taken out): not made again
	if err := EnsureDir(OrchestratorDef{Dir: filepath.Join(t.TempDir(), "gone", "orchestrator")}, "rules"); err == nil {
		t.Error("made in a Desk that isn't there")
	}
}
