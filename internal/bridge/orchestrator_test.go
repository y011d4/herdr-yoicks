package bridge

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func testOrchestratorDef(over func(*OrchestratorDef)) OrchestratorDef {
	d := OrchestratorDef{Name: "work", Label: "Work", Dir: "/data/orchestrators/work", Env: map[string]string{}}
	if over != nil {
		over(&d)
	}
	return d
}

func TestOrchestratorFiles(t *testing.T) {
	files := orchestratorFiles(testOrchestratorDef(nil), "the rules\n")
	md := files["CLAUDE.md"]
	if !strings.Contains(md, "# Orchestrator: Work") || !(strings.Index(md, "@rules.md") < strings.Index(md, "@local.md")) {
		t.Errorf("CLAUDE.md names the orchestrator and imports the rules, then local.md: %q", md)
	}
	if files["rules.md"] != "the rules\n" || len(files) != 3 {
		t.Errorf("files %v", files)
	}
	// agent view off, and no permissions: its tools are on its command line
	var settings map[string]any
	if err := json.Unmarshal([]byte(files[".claude/settings.json"]), &settings); err != nil || len(settings) != 1 || settings["disableAgentView"] != true {
		t.Errorf("settings.json %q", files[".claude/settings.json"])
	}
}

// The dir holds CLAUDE.md, rules.md, .claude/settings.json and local.md (created once, never
// overwritten); the settings.json a TUI orchestrator's dir had (its yoicks allowlist) is replaced.
func TestEnsureOrchestratorDir(t *testing.T) {
	rules, err := os.ReadFile("../../orchestrator/rules.md")
	if err != nil {
		t.Fatal(err)
	}
	def := testOrchestratorDef(func(d *OrchestratorDef) { d.Dir = filepath.Join(t.TempDir(), "work") })
	stale, mine := filepath.Join(def.Dir, ".claude", "settings.json"), filepath.Join(def.Dir, ".claude", "settings.local.json")
	os.MkdirAll(filepath.Dir(stale), 0o777)
	os.WriteFile(stale, []byte(`{"permissions":{"allow":["Bash(yoicks overview)"]}}`), 0o666)
	os.WriteFile(mine, []byte(`{"model":"haiku"}`), 0o666) // the user's
	if err := ensureOrchestratorDir(def, string(rules)); err != nil {
		t.Fatal(err)
	}
	for _, f := range []string{"CLAUDE.md", "rules.md", "local.md"} {
		if _, err := os.Stat(filepath.Join(def.Dir, f)); err != nil {
			t.Error(err)
		}
	}
	if b, _ := os.ReadFile(stale); strings.Contains(string(b), "permissions") || !strings.Contains(string(b), "disableAgentView") {
		t.Errorf("settings.json %s", b)
	}
	if b, _ := os.ReadFile(mine); string(b) != `{"model":"haiku"}` {
		t.Errorf("the user's settings.local.json: %s", b)
	}
	os.WriteFile(filepath.Join(def.Dir, "local.md"), []byte("answer in Japanese\n"), 0o666) // the user's own edit
	if err := ensureOrchestratorDir(def, string(rules)); err != nil {
		t.Fatal(err)
	}
	if b, _ := os.ReadFile(filepath.Join(def.Dir, "local.md")); string(b) != "answer in Japanese\n" {
		t.Errorf("local.md overwritten: %q", b)
	}
	// a dir that never had one, a fresh one too
	if err := ensureOrchestratorDir(testOrchestratorDef(func(d *OrchestratorDef) { d.Dir = filepath.Join(t.TempDir(), "new") }), string(rules)); err != nil {
		t.Fatal(err)
	}
}
