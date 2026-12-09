package account

import (
	"maps"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/y011d4/herdr-yoicks/internal/model"
)

func TestCodexHomeFor(t *testing.T) {
	t.Setenv("HOME", "/home/u")
	type read struct {
		value string
		ok    bool
	}
	none, unread := read{"", true}, read{"", false}
	set := func(v string) read { return read{v, true} }
	for _, c := range []struct {
		name           string
		own            string
		defaultAccount bool
		direnv         read // in the place
		worktree       bool
		want, refused  string
	}{
		{name: "the Desk's own, no direnv: given as env", own: "/c/work", direnv: unread, want: "/c/work"},
		{name: "the Desk's own, direnv sets none: given as env", own: "/c/work", direnv: none, want: "/c/work"},
		{name: "the Desk's own, direnv agrees", own: "/c/work", direnv: set("/c/work/"), want: "/c/work"},
		{name: "the Desk's own, direnv sets another", own: "/c/work", direnv: set("/c/side"), refused: "its direnv CODEX_HOME is /c/side"},
		{name: "none of its own: the dir's direnv one", direnv: set("/c/work"), want: "/c/work"},
		{name: "another account with none anywhere", direnv: none, refused: "has no Codex home"},
		{name: "another account, direnv unreadable", direnv: unread, refused: "has no Codex home"},
		{name: "the default account with none anywhere: Codex's default", defaultAccount: true, direnv: none, want: ""},
		{name: "the default account, direnv unreadable: Codex's default", defaultAccount: true, direnv: unread, want: ""},
		{name: "the default account, the dir's direnv one", defaultAccount: true, direnv: set("/c/personal"), want: "/c/personal"},
		{name: "another account on Codex's default, said so", own: "/home/u/.codex", direnv: none, want: "/home/u/.codex"},
		{name: "a relative one", own: "codex/work", direnv: none, refused: "absolute path"},
		{name: "a relative direnv one", direnv: set("codex/work"), refused: "absolute path"},

		{name: "worktree: direnv sets it", direnv: set("/c/work"), worktree: true, want: "/c/work"},
		{name: "worktree: the Desk's own, direnv agrees", own: "/c/work", direnv: set("/c/work"), worktree: true, want: "/c/work"},
		{name: "worktree: the Desk's own, direnv sets none (no env reaches it)", own: "/c/work", direnv: none, worktree: true, refused: "export CODEX_HOME=/c/work"},
		{name: "worktree: the Desk's own, direnv sets another", own: "/c/work", direnv: set("/c/side"), worktree: true, refused: "its direnv CODEX_HOME is /c/side"},
		{name: "worktree: direnv unreadable", own: "/c/work", direnv: unread, worktree: true, refused: "can't be read"},
		{name: "worktree: the default account with none anywhere", defaultAccount: true, direnv: none, worktree: true, want: ""},
		{name: "worktree: the default account, direnv unreadable", defaultAccount: true, direnv: unread, worktree: true, refused: "can't be read"},
		{name: "worktree: Codex's default said so, direnv sets none", own: "/home/u/.codex", direnv: none, worktree: true, want: "/home/u/.codex"},
		{name: "worktree: another account with none anywhere", direnv: none, worktree: true, refused: "has no Codex home"},
	} {
		t.Run(c.name, func(t *testing.T) {
			got, err := CodexHomeFor(c.own, c.defaultAccount, "/place", c.direnv.value, c.direnv.ok, c.worktree)
			switch {
			case c.refused != "":
				if err == nil || !strings.HasPrefix(err.Error(), "refused: ") || !strings.Contains(err.Error(), c.refused) {
					t.Errorf("got %q, %v; want a refusal with %q", got, err, c.refused)
				}
			case err != nil || got != c.want:
				t.Errorf("got %q, %v; want %q", got, err, c.want)
			}
		})
	}
}

// PaneHomes, and OfPane and OfPid, which read the account the same way: only CLAUDE_CONFIG_DIR, CODEX_HOME and HOME
// come back from the process's environment.
func TestPaneHomes(t *testing.T) {
	t.Setenv("HOME", "/home/u")
	for _, c := range []struct {
		name           string
		env            []string
		account, codex string
	}{
		{"both set", []string{"HOME=/h", "CLAUDE_CONFIG_DIR=/c/claude/work", "CODEX_HOME=/c/codex/work/", "SECRET=x"}, "/c/claude/work/projects", "/c/codex/work"},
		{"neither: the defaults of its HOME", []string{"HOME=/h/"}, "/h/.claude/projects", "/h/.codex"},
		{"as written: a symlink before a `..` would make the cleaned path another dir", []string{"HOME=/h", "CODEX_HOME=/c/shared/../codex"}, "/h/.claude/projects", "/c/shared/../codex"},
		{"a relative CODEX_HOME as written", []string{"HOME=/h", "CODEX_HOME=codex/work"}, "/h/.claude/projects", "codex/work"},
		{"its HOME as written too", []string{"HOME=/h/shared/../"}, "/h/.claude/projects", "/h/shared/../.codex"},
		{"no HOME of its own: the Codex default is in ours", []string{"CLAUDE_CONFIG_DIR=/c/claude/work"}, "/c/claude/work/projects", "/home/u/.codex"},
		{"none of the three: nothing read", []string{"SECRET=x"}, "", ""},
	} {
		t.Run(c.name, func(t *testing.T) {
			pid := standIn(t, nil, c.env...)
			account, codex, err := PaneHomes(paneOf(pid), "p")
			if err != nil || account != c.account || codex != c.codex {
				t.Errorf("got %q, %q, %v; want %q, %q", account, codex, err, c.account, c.codex)
			}
			if got, err := OfPane(paneOf(pid), "p"); got != c.account || err != nil || OfPid(pid) != c.account {
				t.Errorf("OfPane %q, %v; OfPid %q", got, err, OfPid(pid))
			}
		})
	}
	t.Run("a relative CLAUDE_CONFIG_DIR: from the process's own cwd, as Claude Code takes it", func(t *testing.T) {
		dir, _ := filepath.EvalSymlinks(t.TempDir())
		t.Chdir(dir)
		pid := standIn(t, nil, "HOME=/h", "CLAUDE_CONFIG_DIR=.claude-x")
		t.Chdir(t.TempDir()) // ours is elsewhere
		want := filepath.Join(dir, ".claude-x", "projects")
		if account, _, err := PaneHomes(paneOf(pid), "p"); account != want || err != nil || OfPid(pid) != want {
			t.Errorf("PaneHomes %q, %v; OfPid %q; want %q", account, err, OfPid(pid), want)
		}
	})
	t.Run("the shell in the foreground: unknown", func(t *testing.T) {
		if account, codex, err := PaneHomes(paneOf(1), "p"); account != "" || codex != "" || err != nil {
			t.Errorf("got %q, %q, %v", account, codex, err)
		}
	})
}

func TestCodexArgModel(t *testing.T) {
	for _, c := range []struct {
		argv  []string
		model string
		other bool
	}{
		{[]string{"codex"}, "", false},
		{[]string{"codex", "-m", "a"}, "a", true},
		{[]string{"codex", "-ma"}, "a", true},
		{[]string{"codex", "-m=a"}, "a", true},
		{[]string{"codex", "--model=a"}, "a", true},
		{[]string{"codex", "-p", "x", "-m", "a"}, "a", true},
		{[]string{"codex", "-px"}, "", true},
		{[]string{"codex", "--profile=x"}, "", true},
		{[]string{"codex", "-c", "model=a"}, "", true},
		{[]string{"codex", "-cprofile=x"}, "", true},
		{[]string{"codex", "--config=model = a"}, "", true},
		{[]string{"codex", "-c", "model_provider=oss", "--no-alt-screen"}, "", false},
	} {
		if model, other := codexArgModel(c.argv); model != c.model || other != c.other {
			t.Errorf("codexArgModel(%q) = %q, %v; want %q, %v", c.argv, model, other, c.model, c.other)
		}
	}
}

func TestCodexConfigModel(t *testing.T) {
	for text, want := range map[string]string{
		"model = 'a'\n":                         "a",
		"profile = \"x\"\nmodel = \"a\"\n":      "",
		"model = \"a\"\nprofile = \"x\"\n":      "",
		"[profiles.x]\nmodel = \"a\"\n":         "",
		"model_provider = \"oss\"\n":            "",
		"model = \"a\"\n[tui]\nprofile = \"x\"": "a",
	} {
		if got := codexConfigModel(text); got != want {
			t.Errorf("codexConfigModel(%q) = %q, want %q", text, got, want)
		}
	}
}

// A Codex pane's model: the -m its process got, else its Codex home's config.toml; none with a profile, whose model
// may be another, nor where its Codex home can't be told.
func TestPaneCodexModel(t *testing.T) {
	if !IsCodex(&model.AgentInfo{Name: model.Strp("codex")}) || IsCodex(&model.AgentInfo{Name: model.Strp("claude")}) || IsCodex(&model.AgentInfo{}) {
		t.Error("IsCodex")
	}
	home := t.TempDir()
	os.WriteFile(filepath.Join(home, "config.toml"), []byte("# c\nmodel = \"gpt-from-config\"\n\n[profiles.x]\nmodel = \"gpt-other\"\n"), 0o600)
	for _, c := range []struct {
		args []string
		env  []string
		want string
	}{
		{[]string{"codex", "-m", "gpt-from-arg"}, []string{"HOME=/nowhere", "CODEX_HOME=" + home}, "gpt-from-arg"},
		{[]string{"codex", "--no-alt-screen"}, []string{"HOME=/nowhere", "CODEX_HOME=" + home}, "gpt-from-config"},
		{[]string{"codex", "--profile", "x"}, []string{"HOME=/nowhere", "CODEX_HOME=" + home}, ""},
		{[]string{"codex"}, []string{"HOME=/nowhere", "CODEX_HOME=codex"}, ""}, // relative: to the cwd Codex started in
		{[]string{"codex"}, nil, ""}, // neither CODEX_HOME nor HOME
	} {
		pid := standIn(t, c.args, c.env...)
		if got, err := PaneCodexModel(paneOf(pid), "p"); got != c.want || err != nil {
			t.Errorf("%q %q: got %q, %v; want %q", c.args, c.env, got, err, c.want)
		}
	}
	if got, err := PaneCodexModel(paneOf(1), "p"); got != "" || err != nil { // the shell in the foreground
		t.Errorf("got %q, %v", got, err)
	}
}

func TestWithCodexHome(t *testing.T) {
	t.Setenv("HOME", "/home/u")
	account := map[string]string{"CLAUDE_CONFIG_DIR": "/c/claude/work"}
	for _, c := range []struct {
		name, home string
		env, want  map[string]string
	}{
		{"its own home joins the env", "/c/codex/work", account, map[string]string{"CLAUDE_CONFIG_DIR": "/c/claude/work", "CODEX_HOME": "/c/codex/work"}},
		{"with no env yet", "/c/codex/work", nil, map[string]string{"CODEX_HOME": "/c/codex/work"}},
		{"Codex's default stays unset", "/home/u/.codex", account, account},
		{"nothing read: nothing added", "", nil, nil},
		{"one the env sets itself stays", "/c/codex/work", map[string]string{"CODEX_HOME": "/c/codex/side"}, map[string]string{"CODEX_HOME": "/c/codex/side"}},
	} {
		t.Run(c.name, func(t *testing.T) {
			home := ""
			before := maps.Clone(c.env)
			got, err := WithCodexHome(&home, func(string) (map[string]string, error) { home = c.home; return c.env, nil })("p")
			if err != nil || !maps.Equal(got, c.want) || !maps.Equal(c.env, before) {
				t.Errorf("got %v, %v (the env given: %v); want %v", got, err, c.env, c.want)
			}
		})
	}
	t.Run("a relative one is refused, also one that reads as our default (a relative HOME)", func(t *testing.T) {
		t.Setenv("HOME", "profile")
		home := ""
		env, err := WithCodexHome(&home, func(string) (map[string]string, error) { home = "profile/.codex"; return nil, nil })("p")
		if err == nil || !strings.Contains(err.Error(), "relative path") {
			t.Errorf("got %v, %v", env, err)
		}
	})
}
