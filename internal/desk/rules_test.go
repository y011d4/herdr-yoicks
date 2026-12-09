package desk

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/y011d4/herdr-yoicks/internal/fsx"
	"github.com/y011d4/herdr-yoicks/internal/model"
)

func TestRulesText(t *testing.T) {
	for in, want := range map[string]string{"": "", "a": "a\n", "a\n": "a\n", "a\r\nb\r\n": "a\nb\n", "日本語\n\n": "日本語\n\n",
		// the limit is on the text as stored: one byte short of it without its final newline still fits
		strings.Repeat("x", MaxRules-1): strings.Repeat("x", MaxRules-1) + "\n", strings.Repeat("x", MaxRules-1) + "\n": strings.Repeat("x", MaxRules-1) + "\n",
		"a\x00b": "!", "\xff\xfe": "!", strings.Repeat("x", MaxRules+1): "!", strings.Repeat("x", MaxRules): "!"} {
		if got, err := rulesText(in); want == "!" && err == nil || want != "!" && (got != want || err != nil) {
			t.Errorf("%.20q: %.20q %v", in, got, err)
		}
	}
}

// A save names the rev it read: the first makes the file, one over a file changed meanwhile is a conflict with what is
// there now (nothing, once it is gone), what it replaced is kept in the Desk's backups/; a link (to nothing too) is
// neither read nor replaced, nor what it points at; a Desk taken out is gone.
func TestSaveRules(t *testing.T) {
	log := logged(t)
	def := OrchestratorDef{Name: "h1"}.In(t.TempDir())
	os.MkdirAll(def.Desk, 0o700)
	local := filepath.Join(def.Dir, "local.md")
	code := func(err error) string {
		var le *model.LifecycleError
		if errors.As(err, &le) {
			return le.Code
		}
		return "-"
	}
	if v, err := Rules(def, "bundled"); err != nil || v != (RulesView{Editable: true, Builtin: "bundled"}) || RulesRev(def) != "" {
		t.Fatalf("no file yet: %+v %v", v, err)
	}
	if _, _, err := SaveRules(def, "a\x00b", ""); code(err) != "invalid_params" {
		t.Errorf("not text: %v", err)
	}
	rev, _, err := SaveRules(def, "answer in Japanese\r\n- repo o/r", "")
	want := "answer in Japanese\n- repo o/r\n"
	if got, _ := os.ReadFile(local); err != nil || rev != fsx.Rev([]byte(want)) || string(got) != want || RulesRev(def) != rev {
		t.Fatalf("the first save: %q %v, %q", rev, err, got)
	}
	if v, _ := Rules(def, "bundled"); v.Local != want || v.Rev != rev || !v.Editable {
		t.Errorf("read back: %+v", v)
	}
	if !strings.Contains(log.String(), "[rules] h1: local.md saved from the web UI (30 bytes)\n") || strings.Contains(log.String(), "Japanese") {
		t.Errorf("log: %q", log)
	}
	os.WriteFile(local, []byte("the PC's\n"), 0o644)
	if _, current, err := SaveRules(def, "the phone's\n", rev); code(err) != "conflict" || string(current) != "the PC's\n" {
		t.Fatalf("a conflict: %q %v", current, err)
	}
	if _, _, err := SaveRules(def, "the phone's\n", fsx.Rev([]byte("the PC's\n"))); err != nil {
		t.Fatal(err)
	}
	backups, _ := os.ReadDir(filepath.Join(def.Desk, "backups", "local.md"))
	if kept, _ := os.ReadFile(filepath.Join(def.Desk, "backups", "local.md", backups[0].Name())); len(backups) != 1 || string(kept) != "the PC's\n" {
		t.Errorf("backups: %v %q", backups, kept)
	}
	os.Remove(local)
	if _, current, err := SaveRules(def, "again\n", fsx.Rev([]byte("the phone's\n"))); code(err) != "conflict" || current != nil {
		t.Errorf("gone meanwhile: %q %v", current, err)
	}
	target := filepath.Join(t.TempDir(), "dotfiles.md")
	os.WriteFile(target, []byte("linked\n"), 0o644)
	for _, to := range []string{filepath.Join(def.Dir, "nowhere"), target} {
		os.Remove(local)
		os.Symlink(to, local)
		if v, err := Rules(def, ""); err != nil || v.Local != "" || v.Rev != "" || v.Editable || RulesRev(def) != "" {
			t.Errorf("a link to %s: %+v %v", to, v, err)
		}
		if _, _, err := SaveRules(def, "new\n", ""); code(err) != "not_editable" {
			t.Errorf("a save over a link to %s: %v", to, err)
		}
	}
	if b, _ := os.ReadFile(target); string(b) != "linked\n" {
		t.Errorf("the link's target: %q", b)
	}
	if os.Getuid() != 0 { // a dir that can't be read (root reads it all the same)
		os.Chmod(def.Dir, 0)
		if _, err := Rules(def, ""); err == nil || RulesRev(def) != "" {
			t.Error("read an unreadable dir")
		}
		os.Chmod(def.Dir, 0o700)
	}
	os.RemoveAll(def.Dir)
	os.WriteFile(def.Dir, nil, 0o600) // its dir can't be made
	if _, _, err := SaveRules(def, "x\n", ""); code(err) != "error" {
		t.Errorf("no dir for it: %v", err)
	}
	os.RemoveAll(def.Desk)
	if _, _, err := SaveRules(def, "x\n", ""); code(err) != "gone" {
		t.Errorf("a Desk taken out: %v", err)
	}
}
