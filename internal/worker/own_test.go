package worker

import (
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"github.com/y011d4/herdr-yoicks/internal/account"
	"github.com/y011d4/herdr-yoicks/internal/desk"
	"github.com/y011d4/herdr-yoicks/internal/gitx"
	"github.com/y011d4/herdr-yoicks/internal/model"
	"github.com/y011d4/herdr-yoicks/tools/fakeherdr"
)

// needsAccounts skips a test whose agents' accounts are read from /proc (Linux only).
func needsAccounts(t *testing.T) {
	t.Helper()
	if runtime.GOOS != "linux" {
		t.Skip("a pane's Claude account is read from /proc: Linux only")
	}
}

// standIn is a process with env, as a pane's agent: its pid.
func standIn(t *testing.T, env ...string) int {
	t.Helper()
	cmd := exec.Command("sleep", "600")
	cmd.Env = append(env, "PATH="+os.Getenv("PATH"))
	if err := fakeherdr.StartAgent(cmd); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { cmd.Process.Kill(); cmd.Wait() })
	return cmd.Process.Pid
}

func processInfo(pid int) json.RawMessage {
	return json.RawMessage(fmt.Sprintf(`{"process_info":{"shell_pid":1,"foreground_process_group_id":%d}}`, pid))
}

// gitT runs git for a test fixture, independent of the machine's git config.
func gitT(t *testing.T, args ...string) string {
	t.Helper()
	cmd := exec.Command("git", args...)
	cmd.Env = append(os.Environ(), "GIT_CONFIG_NOSYSTEM=1", "GIT_CONFIG_GLOBAL=/dev/null",
		"GIT_AUTHOR_NAME=t", "GIT_AUTHOR_EMAIL=t@t", "GIT_COMMITTER_NAME=t", "GIT_COMMITTER_EMAIL=t@t")
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("git %v: %v\n%s", args, err, out)
	}
	return string(out)
}

// fakeDirenv puts a direnv on PATH that sources the dir's own .envrc, and HOME at home.
func fakeDirenv(t *testing.T, home string) {
	bin := t.TempDir()
	os.WriteFile(filepath.Join(bin, "direnv"), []byte("#!/bin/sh\ncd \"$2\" || exit 1\n[ -f .envrc ] && . ./.envrc\nshift 2\nexec \"$@\"\n"), 0o755)
	t.Setenv("PATH", bin+":"+os.Getenv("PATH"))
	t.Setenv("HOME", home)
}

func TestOwnPane(t *testing.T) {
	needsAccounts(t)
	work := t.TempDir()
	own := account.ForConfigDir(work, "")
	pids := map[string]int{"mine": standIn(t, "CLAUDE_CONFIG_DIR="+work), "theirs": standIn(t, "HOME=/nowhere")}
	rpc := func(method string, params map[string]any) (json.RawMessage, error) {
		if method == "pane.process_info" {
			return processInfo(pids[params["pane_id"].(string)]), nil
		}
		switch params["target"] {
		case "down":
			return nil, errors.New("connection refused")
		case "nobody":
			return json.RawMessage(`{"agent":null}`), nil
		}
		return json.Marshal(obj{"agent": obj{"pane_id": params["target"]}})
	}
	for _, c := range []struct{ target, own, pane, err string }{
		{"mine", own, "mine", ""},
		{"theirs", own, "", "refused: theirs is not an agent of this Claude account"},
		{"mine", "", "", "refused: mine is not"},
		{"nobody", own, "", "refused: nobody is not"},
		{"down", own, "", "down: connection refused"},
	} {
		pane, err := OwnPane(rpc, c.target, c.own)
		if pane != c.pane || c.err == "" && err != nil || c.err != "" && (err == nil || !strings.HasPrefix(err.Error(), c.err)) {
			t.Errorf("%s (own %q): %q, %v", c.target, c.own, pane, err)
		}
	}
}

// StartOwn on herdr faked, the started agent a real process (its env is read from /proc), direnv a script that
// sources the dir's own .envrc: a repo in an org dir, each with an .envrc of its own.
func TestStartOwn(t *testing.T) {
	needsAccounts(t)
	tmp := t.TempDir()
	home, work, other := filepath.Join(tmp, "home"), filepath.Join(tmp, "claude-work"), filepath.Join(tmp, "claude-other")
	codexWork, codexSide := filepath.Join(tmp, "codex-work"), filepath.Join(tmp, "codex-side")
	fakeDirenv(t, home)
	t.Setenv("CODEX_HOME", codexSide) // the test's own: never the worker's
	profiles := func() map[string]desk.LaunchProfile {
		return desk.ParseProfiles(map[string]any{"codex-auto": map[string]any{"argv": []any{"codex", "--full-auto"}}})
	}
	workAccount, defaultAccount := account.ForConfigDir(work, ""), account.ForConfigDir("", "")
	inWork, workCodex := "export CLAUDE_CONFIG_DIR="+work+"\n", []string{"CLAUDE_CONFIG_DIR=" + work, "CODEX_HOME=" + codexWork}

	for _, c := range []struct {
		name             string
		own, ownCodex    string
		opt              map[string]string // past cwd: the repo
		envrc, orgEnvrc  string            // the repo's .envrc, its org dir's
		notGit, existing bool              // the dir is no git checkout; a workspace is already at it
		agent            []string          // the started agent's env
		wantEnv          map[string]string // the new tab's or workspace's (or the worktree's path)
		refused          string            // the error has it
		started          bool              // herdr was asked anything
	}{
		{name: "the Desk's Codex home is the worker's env", own: workAccount, ownCodex: codexWork, opt: map[string]string{"profile": "codex"}, envrc: inWork,
			agent: workCodex, wantEnv: map[string]string{Mark: "1", "CLAUDE_CONFIG_DIR": work, "CODEX_HOME": codexWork}, started: true},
		{name: "a profile of the codex kind counts", own: workAccount, ownCodex: codexWork, opt: map[string]string{"profile": "codex-auto"}, envrc: inWork,
			agent: workCodex, wantEnv: map[string]string{Mark: "1", "CLAUDE_CONFIG_DIR": work, "CODEX_HOME": codexWork}, started: true},
		{name: "with none of its own, the dir's direnv one", own: workAccount, opt: map[string]string{"profile": "codex"}, envrc: inWork + "export CODEX_HOME=" + codexWork + "\n",
			agent: workCodex, wantEnv: map[string]string{Mark: "1", "CLAUDE_CONFIG_DIR": work, "CODEX_HOME": codexWork}, started: true},
		{name: "one that came up on another Codex home is stopped", own: workAccount, ownCodex: codexWork, opt: map[string]string{"profile": "codex"}, envrc: inWork,
			agent:   []string{"CLAUDE_CONFIG_DIR=" + work, "CODEX_HOME=" + codexSide},
			refused: "the agent came up on another Codex home (" + codexSide + ") than this account's (" + codexWork + "): it was stopped", started: true},
		{name: "one that came up on Codex's default is stopped", own: workAccount, ownCodex: codexWork, opt: map[string]string{"profile": "codex"}, envrc: inWork,
			agent: []string{"CLAUDE_CONFIG_DIR=" + work}, refused: "the agent came up on another Codex home (" + home + "/.codex)", started: true},
		{name: "another account with no Codex home starts nothing", own: workAccount, opt: map[string]string{"profile": "codex"}, envrc: inWork,
			refused: "refused: this Claude account has no Codex home"},
		{name: "a dir whose direnv sets another Codex home starts nothing", own: workAccount, ownCodex: codexWork, opt: map[string]string{"profile": "codex"},
			envrc: inWork + "export CODEX_HOME=" + codexSide + "\n", refused: "its direnv CODEX_HOME is " + codexSide},
		{name: "the default account with none runs on Codex's default, nothing set", own: defaultAccount, opt: map[string]string{"profile": "codex"},
			wantEnv: map[string]string{Mark: "1"}, started: true},
		{name: "the default account, but the agent has another", own: defaultAccount, opt: map[string]string{"profile": "codex"},
			agent: []string{"CODEX_HOME=" + codexSide}, refused: "the agent came up on another Codex home", started: true},
		{name: "a Claude worker (the default profile) needs none", own: workAccount, envrc: inWork,
			agent: []string{"CLAUDE_CONFIG_DIR=" + work}, wantEnv: map[string]string{Mark: "1", "CLAUDE_CONFIG_DIR": work}, started: true},
		{name: "a Claude worker gets the Desk's Codex home too (for a codex it runs), unchecked", own: workAccount, ownCodex: codexWork, envrc: inWork,
			agent:   []string{"CLAUDE_CONFIG_DIR=" + work, "CODEX_HOME=" + codexSide},
			wantEnv: map[string]string{Mark: "1", "CLAUDE_CONFIG_DIR": work, "CODEX_HOME": codexWork}, started: true},
		{name: "one that came up under another account is stopped", own: workAccount, envrc: inWork, agent: []string{"CLAUDE_CONFIG_DIR=" + other},
			refused: "the agent came up under another Claude account: it was stopped", started: true},
		{name: "a dir of another account starts nothing", own: workAccount, envrc: "export CLAUDE_CONFIG_DIR=" + other + "\n",
			refused: "is not under this Claude account (its direnv CLAUDE_CONFIG_DIR differs)"},
		{name: "no account of its own starts nothing", refused: "is not under this Claude account"},
		{name: "a tab in the workspace already at the dir", own: defaultAccount, existing: true, wantEnv: map[string]string{Mark: "1"}, started: true},
		{name: "a dir that is no git checkout is refused", own: defaultAccount, notGit: true, refused: "is not in a git checkout"},
		{name: "a dir that is no git checkout, with a reason", own: defaultAccount, notGit: true, opt: map[string]string{"outside-repo": "notes"},
			wantEnv: map[string]string{Mark: "1"}, started: true},
		// a new worktree's shell gets the env a new tab's does (layout.apply over its first tab); its account and Codex home
		// are checked where its checkout goes (next to the repo), whatever the repo's own dir sets
		{name: "a worktree on its org's Codex home", own: defaultAccount, opt: map[string]string{"profile": "codex", "worktree": "feat"},
			orgEnvrc: "export CODEX_HOME=" + codexWork + "\n", agent: []string{"CODEX_HOME=" + codexWork}, wantEnv: map[string]string{Mark: "1", "CODEX_HOME": codexWork}, started: true},
		{name: "a worktree gets the account and the Desk's Codex home as env, where direnv sets no Codex home", own: workAccount, ownCodex: codexWork,
			opt: map[string]string{"profile": "codex", "worktree": "feat"}, envrc: inWork, orgEnvrc: inWork, agent: workCodex,
			wantEnv: map[string]string{Mark: "1", "CLAUDE_CONFIG_DIR": work, "CODEX_HOME": codexWork}, started: true},
		{name: "a worktree agent on another Codex home is stopped, the worktree kept", own: defaultAccount, opt: map[string]string{"profile": "codex", "worktree": "feat"},
			orgEnvrc: "export CODEX_HOME=" + codexWork + "\n", refused: "the agent came up on another Codex home (" + home + "/.codex) than this account's (" + codexWork + "): it was stopped; its worktree", started: true},
		{name: "a worktree of a dir of another account starts nothing", own: workAccount, opt: map[string]string{"worktree": "feat"}, envrc: inWork,
			refused: "is not under this Claude account (its direnv CLAUDE_CONFIG_DIR differs, or can't be read)"},
		// worktree remove has only the checkout's dir to tell whose it is, so a worktree is made only where direnv can tell
		{name: "a worktree where direnv can't tell the account starts nothing", own: workAccount, opt: map[string]string{"worktree": "feat"}, envrc: inWork,
			orgEnvrc: "exit 1\n", refused: "(its direnv CLAUDE_CONFIG_DIR differs, or can't be read)"},
	} {
		t.Run(c.name, func(t *testing.T) {
			org := t.TempDir()
			dir := filepath.Join(org, "repo")
			os.Mkdir(dir, 0o755)
			if !c.notGit {
				gitT(t, "init", "-q", "-b", "main", dir)
				gitT(t, "-C", dir, "commit", "-q", "--allow-empty", "-m", "init")
			}
			os.WriteFile(filepath.Join(dir, ".envrc"), []byte(c.envrc), 0o644)
			os.WriteFile(filepath.Join(org, ".envrc"), []byte(c.orgEnvrc), 0o644)
			pid := standIn(t, append([]string{"HOME=" + home}, c.agent...)...)
			params := map[string]map[string]any{}
			var calls []string
			rpc := func(method string, p map[string]any) (json.RawMessage, error) {
				calls, params[method] = append(calls, method), p
				switch method {
				case "session.snapshot":
					if c.existing {
						return json.Marshal(obj{"snapshot": model.RawSnapshot{Panes: []model.RawPane{{PaneID: "p0", WorkspaceID: "w7", Cwd: dir}}}})
					}
					return json.RawMessage(`{"snapshot":{"workspaces":[],"panes":[]}}`), nil
				case "workspace.create", "tab.create":
					return json.RawMessage(`{"root_pane":{"pane_id":"n1"}}`), nil
				case "worktree.create":
					return json.RawMessage(`{"worktree":{"path":"` + dir + `-wt-feat"},"workspace":{"workspace_id":"w9"},"tab":{"tab_id":"t9"},"root_pane":{"pane_id":"n0"}}`), nil
				case "layout.apply":
					return json.RawMessage(`{"layout":{"root":{"type":"pane","pane_id":"n1"}}}`), nil
				case "agent.start", "agent.get":
					return json.RawMessage(`{"agent":{"pane_id":"n1","agent":"x"}}`), nil
				case "pane.process_info":
					return processInfo(pid), nil
				}
				return json.RawMessage(`{}`), nil
			}
			opt := map[string]string{"cwd": dir}
			maps.Copy(opt, c.opt)
			pane, started, err := StartOwn(rpc, profiles, c.own, c.ownCodex, nil, "w-x", opt)
			if len(calls) > 0 != c.started {
				t.Errorf("herdr calls %v", calls)
			}
			if c.refused != "" {
				if err == nil || !strings.Contains(err.Error(), c.refused) {
					t.Fatalf("got %q, %v; want an error with %q", pane, err, c.refused)
				}
				if c.started && calls[len(calls)-1] != "pane.close" {
					t.Errorf("not stopped: %v", calls)
				}
				return
			}
			if err != nil || pane != "n1" {
				t.Fatalf("got %q %q, %v", pane, started, err)
			}
			switch {
			case c.opt["worktree"] != "":
				eq(t, "worktree", []any{params["worktree.create"]["path"], params["worktree.create"]["env"], started}, []any{dir + "-wt-feat", nil, "started w-x (pane n1) in " + dir + "-wt-feat"})
				eq(t, "its tab", params["layout.apply"], map[string]any{"tab_id": "t9", "focus": false,
					"root": map[string]any{"type": "pane", "cwd": dir + "-wt-feat", "env": launchEnv(c.wantEnv)}})
			case c.existing:
				eq(t, "tab", []any{params["tab.create"]["workspace_id"], params["tab.create"]["env"]}, []any{"w7", launchEnv(c.wantEnv)})
			default:
				eq(t, "workspace's env", params["workspace.create"]["env"], launchEnv(c.wantEnv))
			}
		})
	}
}

// No worker starts in or above a Claude account's config dir (the caller's, the default one, the fenced ones: every
// Desk's), a Codex home or the plugin's own dirs, however its dir is spelled, whatever reason outside_repo gives; nor
// a new worktree of a repository that is. A repository beside them, its worktree and a lookup elsewhere start.
func TestStartOwnFence(t *testing.T) {
	needsAccounts(t)
	tmp := t.TempDir()
	home := filepath.Join(tmp, "home")
	fakeDirenv(t, home)
	t.Setenv("CODEX_HOME", "")
	other, mine, data := filepath.Join(tmp, "accounts", "other"), filepath.Join(tmp, "accounts", "mine"), filepath.Join(tmp, "data")
	codex, deep, dots, code := filepath.Join(tmp, "codex-mine"), filepath.Join(tmp, "elsewhere", "deep"), filepath.Join(tmp, "dots"), filepath.Join(tmp, "code")
	for _, d := range []string{filepath.Join(home, ".claude"), filepath.Join(home, ".codex"), filepath.Join(other, "plugins"), filepath.Join(mine, "sub"),
		filepath.Join(data, "desks", "work", "orchestrator"), codex, deep, filepath.Join(tmp, "elsewhere", "other2"), filepath.Join(tmp, "notes"),
		filepath.Join(tmp, "accounts", "other-notes"), code, filepath.Join(dots, "zsh"), filepath.Join(dots, "claude")} {
		os.MkdirAll(d, 0o755)
	}
	for _, r := range []string{filepath.Join(other, "plugins", "market"), filepath.Join(code, "app"), dots} {
		gitT(t, "init", "-q", "-b", "main", r)
		gitT(t, "-C", r, "commit", "-q", "--allow-empty", "-m", "init")
	}
	os.Symlink(filepath.Join(other, "plugins"), filepath.Join(code, "into-other"))
	os.Symlink(deep, filepath.Join(tmp, "lnk"))
	os.Symlink(filepath.Join(code, "app"), filepath.Join(code, "to-app"))
	os.MkdirAll(filepath.Join(tmp, "real2"), 0o755)
	os.Symlink(filepath.Join(tmp, "real2"), filepath.Join(tmp, "lnk2"))
	os.WriteFile(filepath.Join(tmp, "notes", "todo.txt"), nil, 0o644)
	os.WriteFile(filepath.Join(mine, "sub", ".envrc"), []byte("export CLAUDE_CONFIG_DIR="+mine+"\n"), 0o644)
	// as a Desk's config gives them: another account, one spelled through a link and `..` (the kernel's reading:
	// elsewhere/other2), one not made yet behind a link, a dotfiles repository's account dir, the plugin's data
	fenced := []string{other, tmp + "/lnk/../other2", tmp + "/lnk2/newacc", filepath.Join(dots, "claude"), data}
	defaultAccount := account.ForConfigDir("", "")
	pid := standIn(t, "HOME="+home)
	const fence = "is in or above a Claude account's config dir, a Codex home or yoicks' own files"

	for _, c := range []struct {
		name, cwd, own string
		opt            map[string]string
		refused        string // the error has it
		chdir, herdrAt string // the test's own cwd; the dir herdr is given (default cwd)
	}{
		{name: "in another account's config dir, with a reason", cwd: filepath.Join(other, "plugins"), opt: map[string]string{"outside-repo": "a lookup"}, refused: fence},
		{name: "a checkout in another account's config dir", cwd: filepath.Join(other, "plugins", "market"), refused: fence},
		{name: "a link into another account's config dir", cwd: filepath.Join(code, "into-other"), opt: map[string]string{"outside-repo": "a lookup"}, refused: fence},
		{name: "a dir written with ..", cwd: filepath.Join(code, "..", "accounts", "other"), opt: map[string]string{"outside-repo": "a lookup"}, refused: fence},
		{name: "a fenced dir written through a link and ..", cwd: filepath.Join(tmp, "elsewhere", "other2"), opt: map[string]string{"outside-repo": "a lookup"}, refused: fence},
		{name: "above the default account's (home)", cwd: home, opt: map[string]string{"outside-repo": "a lookup"}, refused: fence},
		{name: "the default account's", cwd: filepath.Join(home, ".claude"), opt: map[string]string{"outside-repo": "a lookup"}, refused: fence},
		{name: "the caller's own", cwd: filepath.Join(mine, "sub"), own: account.ForConfigDir(mine, ""), opt: map[string]string{"outside-repo": "a lookup"}, refused: fence},
		{name: "the caller's Codex home", cwd: codex, opt: map[string]string{"outside-repo": "a lookup"}, refused: fence},
		{name: "Codex's default home", cwd: filepath.Join(home, ".codex"), opt: map[string]string{"outside-repo": "a lookup"}, refused: fence},
		{name: "the plugin's data (a Desk's dir)", cwd: filepath.Join(data, "desks", "work", "orchestrator"), opt: map[string]string{"outside-repo": "a lookup"}, refused: fence},
		{name: "above every account", cwd: filepath.Join(tmp, "accounts"), opt: map[string]string{"outside-repo": "a lookup"}, refused: fence},
		{name: "a worktree of a repository holding an account's dir", cwd: filepath.Join(dots, "zsh"), opt: map[string]string{"worktree": "feat"}, refused: fence},
		{name: "a worktree of a repository in an account's dir", cwd: filepath.Join(other, "plugins", "market"), opt: map[string]string{"worktree": "feat"}, refused: fence},
		{name: "a repository beside them", cwd: filepath.Join(code, "app")},
		{name: "its new worktree", cwd: filepath.Join(code, "app"), opt: map[string]string{"worktree": "feat"}},
		{name: "a lookup elsewhere", cwd: filepath.Join(tmp, "notes"), opt: map[string]string{"outside-repo": "a lookup"}},
		{name: "a dir whose name only begins like an account's", cwd: filepath.Join(tmp, "accounts", "other-notes"), opt: map[string]string{"outside-repo": "a lookup"}},
		{name: "a dotfiles repository's other dir, in place", cwd: filepath.Join(dots, "zsh")},
		// herdr opens the shell in what was checked: never a path its own process reads another way, nor one that is
		// no dir (its shell would open in $HOME, above the default account's)
		{name: "a link to a repository: herdr is given where it points", cwd: filepath.Join(code, "to-app"), herdrAt: filepath.Join(code, "app")},
		{name: "a path read per process: herdr is given this one's reading", cwd: "/proc/self/cwd", chdir: filepath.Join(code, "app"), herdrAt: filepath.Join(code, "app")},
		{name: "a dir that doesn't exist", cwd: filepath.Join(tmp, "nowhere"), opt: map[string]string{"outside-repo": "a lookup"}, refused: "is not a directory"},
		{name: "a file", cwd: filepath.Join(tmp, "notes", "todo.txt"), opt: map[string]string{"outside-repo": "a lookup"}, refused: "is not a directory"},
		{name: "above a fenced dir not made yet, written through a link", cwd: filepath.Join(tmp, "real2"), opt: map[string]string{"outside-repo": "a lookup"}, refused: fence},
	} {
		t.Run(c.name, func(t *testing.T) {
			if c.chdir != "" {
				t.Chdir(c.chdir)
			}
			var calls []string
			herdrAt := ""
			rpc := func(method string, p map[string]any) (json.RawMessage, error) {
				calls = append(calls, method)
				switch method {
				case "session.snapshot":
					return json.RawMessage(`{"snapshot":{"workspaces":[],"panes":[]}}`), nil
				case "workspace.create":
					herdrAt, _ = p["cwd"].(string)
				case "worktree.create":
					return json.RawMessage(`{"worktree":{"path":"` + c.cwd + `-wt-feat"},"workspace":{"workspace_id":"w9"},"tab":{"tab_id":"t9"},"root_pane":{"pane_id":"n0"}}`), nil
				case "layout.apply":
					return json.RawMessage(`{"layout":{"root":{"type":"pane","pane_id":"n1"}}}`), nil
				case "agent.start", "agent.get":
					return json.RawMessage(`{"agent":{"pane_id":"n1","agent":"x"}}`), nil
				case "pane.process_info":
					return processInfo(pid), nil
				}
				return json.RawMessage(`{"root_pane":{"pane_id":"n1"}}`), nil
			}
			opt := map[string]string{"cwd": c.cwd}
			maps.Copy(opt, c.opt)
			_, _, err := StartOwn(rpc, func() map[string]desk.LaunchProfile { return desk.ParseProfiles(nil) }, model.FirstNonEmpty(c.own, defaultAccount), codex, fenced, "w-x", opt)
			if c.refused != "" {
				if err == nil || !strings.Contains(err.Error(), c.refused) || len(calls) > 0 {
					t.Errorf("got %v, herdr %v; want a refusal with %q and no herdr call", err, calls, c.refused)
				}
				return
			}
			if err != nil {
				t.Errorf("refused: %v", err)
			}
			if want := model.FirstNonEmpty(c.herdrAt, c.cwd); c.opt["worktree"] == "" && herdrAt != want {
				t.Errorf("herdr was given %q, want %q", herdrAt, want)
			}
		})
	}
}

// RemoveWorktree on real git: herdr's worktree.remove stood in for by the `git worktree remove` it runs; direnv and
// gh faked (no .envrc: the default account; gh's merged PR heads from a file).
func TestRemoveWorktree(t *testing.T) {
	tmp := t.TempDir()
	bin := filepath.Join(tmp, "bin")
	os.Mkdir(bin, 0o755)
	os.WriteFile(filepath.Join(bin, "direnv"), []byte("#!/bin/sh\ncd \"$2\" && shift 2 && exec \"$@\"\n"), 0o755)
	os.WriteFile(filepath.Join(bin, "gh"), []byte("#!/bin/sh\ncat \""+tmp+"/gh-heads\" 2>/dev/null\n"), 0o755)
	t.Setenv("PATH", bin+":"+os.Getenv("PATH"))
	t.Setenv("GIT_CONFIG_GLOBAL", "/dev/null")
	t.Setenv("GIT_CONFIG_NOSYSTEM", "1")
	own := account.ForConfigDir("", "")
	mergeAndDetach := func(t *testing.T, repo, wt, branch string) {
		gitT(t, "-C", repo, "merge", "-q", "--no-ff", "-m", "merge", branch)
		gitT(t, "-C", repo, "push", "-q", "origin", "main")
		gitT(t, "-C", wt, "checkout", "-q", "--detach", "origin/main")
	}
	hasBranch := func(repo, branch string) bool {
		return exec.Command("git", "-C", repo, "rev-parse", "-q", "--verify", "refs/heads/"+branch).Run() == nil
	}
	madeForFeatX := func(expired bool) func(t *testing.T, repo, wt string) {
		return func(t *testing.T, repo, wt string) {
			mergeAndDetach(t, repo, wt, "feat/x")
			gitT(t, "-C", repo, "branch", "-q", "feat-x", "origin/main")
			gitT(t, "-C", wt, "checkout", "-q", "feat-x")
			gitT(t, "-C", wt, "reset", "-q", "--hard", "HEAD")
			gitT(t, "-C", wt, "checkout", "-q", "--detach")
			gitT(t, "-C", repo, "branch", "-q", "-D", "feat/x")
			if expired { // only the reset and leaving feat-x are left
				for i := strings.Count(gitT(t, "-C", wt, "reflog", "--format=%gs", "HEAD"), "\n") - 1; i > 1; i-- {
					gitT(t, "-C", wt, "reflog", "delete", fmt.Sprintf("HEAD@{%d}", i))
				}
				eq(t, "reflog", gitT(t, "-C", wt, "reflog", "--format=%gs", "HEAD"), "checkout: moving from feat-x to HEAD\nreset: moving to HEAD\n")
			}
		}
	}
	noBranch := " (no branch deleted: its reflog and name show no local branch it was made for)"

	for _, c := range []struct {
		name, branch string
		prep         func(t *testing.T, repo, wt string)
		out          string // past "removed <wt>"; "refused: …" the error, past which "<wt> was left as it is"
		kept         bool   // the branch (or keptBranch) is still there
		keptBranch   string
	}{
		{name: "on its merged branch, the checkout and the branch go", branch: "done", out: " and branch done",
			prep: func(t *testing.T, repo, _ string) {
				gitT(t, "-C", repo, "merge", "-q", "--no-ff", "-m", "merge", "done")
				gitT(t, "-C", repo, "push", "-q", "origin", "main")
			}},
		{name: "detached in origin/main, its merged branch (named in the dir) goes too", branch: "feat/x", out: " and branch feat/x",
			prep: func(t *testing.T, repo, wt string) { mergeAndDetach(t, repo, wt, "feat/x") }},
		{name: "detached in origin/main, its squash-merged branch (a merged PR's head per gh) goes too", branch: "sq", out: " and branch sq",
			prep: func(t *testing.T, repo, wt string) {
				gitT(t, "-C", repo, "merge", "-q", "--squash", "sq")
				gitT(t, "-C", repo, "commit", "-q", "--allow-empty", "-m", "squash")
				gitT(t, "-C", repo, "push", "-q", "origin", "main")
				gitT(t, "-C", wt, "checkout", "-q", "--detach", "origin/main")
				os.WriteFile(filepath.Join(tmp, "gh-heads"), []byte(gitT(t, "-C", repo, "rev-parse", "sq")), 0o644)
			}},
		{name: "detached in origin/main, its branch not merged stays", branch: "wip", kept: true,
			out:  " (branch wip kept: git can't tell it is merged into origin/main (nor gh that it is a merged PR's head))",
			prep: func(t *testing.T, _, wt string) { gitT(t, "-C", wt, "checkout", "-q", "--detach", "origin/main") }},
		{name: "detached in origin/main, with no branch named after it", branch: "old", out: noBranch,
			prep: func(t *testing.T, repo, wt string) {
				mergeAndDetach(t, repo, wt, "old")
				gitT(t, "-C", repo, "branch", "-q", "-D", "old")
			}},
		{name: "detached, made for feat/x now gone, a merged feat-x named alike and checked out in it later stays", branch: "feat/x",
			prep: madeForFeatX(false), out: noBranch, kept: true, keptBranch: "feat-x"},
		{name: "the same, its reflog expired down to a later reset", branch: "feat/x", prep: madeForFeatX(true), out: noBranch, kept: true, keptBranch: "feat-x"},
		{name: "detached at a commit not in origin/main is refused", branch: "ahead", kept: true,
			prep: func(t *testing.T, _, wt string) { gitT(t, "-C", wt, "checkout", "-q", "--detach") },
			out:  "refused: its HEAD is detached at a commit not in origin/main"},
		{name: "detached in origin/main with an untracked file is refused", branch: "dirty", kept: true,
			prep: func(t *testing.T, repo, wt string) {
				mergeAndDetach(t, repo, wt, "dirty")
				os.WriteFile(filepath.Join(wt, "notes.txt"), []byte("x"), 0o644)
			},
			out: "refused: it has uncommitted or untracked files"},
		{name: "on its branch not merged is refused", branch: "open", kept: true, out: "refused: open has commits not merged into origin/main (nor the head of a merged PR)"},
	} {
		t.Run(c.name, func(t *testing.T) {
			os.Remove(filepath.Join(tmp, "gh-heads"))
			// a repo with an origin and a worktree <repo>-wt-<branch> one commit ahead, its idle shell left in it, and an
			// ignored build output
			dir := t.TempDir()
			repo := filepath.Join(dir, "repo")
			gitT(t, "init", "-q", "--bare", "-b", "main", filepath.Join(dir, "origin.git"))
			gitT(t, "init", "-q", "-b", "main", repo)
			os.WriteFile(filepath.Join(repo, ".gitignore"), []byte("bin/\n"), 0o644)
			gitT(t, "-C", repo, "add", ".gitignore")
			gitT(t, "-C", repo, "commit", "-q", "-m", "init")
			gitT(t, "-C", repo, "remote", "add", "origin", filepath.Join(dir, "origin.git"))
			gitT(t, "-C", repo, "push", "-q", "origin", "main")
			gitT(t, "-C", repo, "remote", "set-head", "origin", "main")
			wt := repo + "-wt-" + gitx.UnsafePathChars.ReplaceAllString(c.branch, "-")
			gitT(t, "-C", repo, "worktree", "add", "-q", "-b", c.branch, wt)
			gitT(t, "-C", wt, "commit", "-q", "--allow-empty", "-m", "work")
			os.MkdirAll(filepath.Join(wt, "bin"), 0o755)
			os.WriteFile(filepath.Join(wt, "bin", "yoicks"), nil, 0o755)
			if c.prep != nil {
				c.prep(t, repo, wt)
			}
			linked := true
			rpc := func(string, map[string]any) (json.RawMessage, error) {
				return json.Marshal(obj{"snapshot": model.RawSnapshot{
					Workspaces: []model.RawWorkspace{{WorkspaceID: "w1", Worktree: &model.RawWorktree{RepoRoot: repo, CheckoutPath: wt, IsLinkedWorktree: &linked}}},
					Panes:      []model.RawPane{{PaneID: "p1", WorkspaceID: "w1", Cwd: wt}},
				}})
			}
			slow := func(method string, params map[string]any) (json.RawMessage, error) {
				if method != "worktree.remove" || params["workspace_id"] != "w1" {
					t.Fatalf("slow %s %v", method, params)
				}
				if out, err := exec.Command("git", "-C", repo, "worktree", "remove", wt).CombinedOutput(); err != nil {
					if strings.Contains(string(out), "contains modified or untracked files") {
						return nil, &model.HerdrError{Code: "dirty_worktree_requires_force", Message: string(out)}
					}
					return nil, errors.New(string(out))
				}
				return json.RawMessage(`{}`), nil
			}
			out, err := RemoveWorktree(rpc, slow, own, wt)
			if strings.HasPrefix(c.out, "refused: ") {
				eq(t, "err", fmt.Sprint(err), c.out+"; "+wt+" was left as it is")
			} else {
				eq(t, "removed", []any{out, err}, []any{"removed " + wt + c.out, nil})
			}
			_, statErr := os.Stat(wt)
			eq(t, "the checkout gone", os.IsNotExist(statErr), err == nil)
			eq(t, "the branch kept", hasBranch(repo, model.FirstNonEmpty(c.keptBranch, c.branch)), c.kept)
		})
	}

	// the refusals before git is asked anything
	linked, d := true, t.TempDir()
	for _, c := range []struct {
		name, own string
		snap      any // session.snapshot's, or its error
		why       string
	}{
		{"herdr unreachable", own, errors.New("connection refused"), "connection refused"},
		{"not a worktree herdr has open", own, model.RawSnapshot{}, "refused: not a linked worktree open in herdr"},
		{"not this account's", "", model.RawSnapshot{Workspaces: []model.RawWorkspace{{WorkspaceID: "w1", Worktree: &model.RawWorktree{RepoRoot: "/r", CheckoutPath: d, IsLinkedWorktree: &linked}}}},
			"refused: it is not under this Claude account"},
		{"an agent still in it", own, model.RawSnapshot{Workspaces: []model.RawWorkspace{{WorkspaceID: "w1", Worktree: &model.RawWorktree{RepoRoot: "/r", CheckoutPath: d, IsLinkedWorktree: &linked}}},
			Panes: []model.RawPane{{PaneID: "p1", WorkspaceID: "w1", Agent: "claude"}}}, "refused: an agent still runs in it (end it with /exit first)"},
	} {
		rpc := func(string, map[string]any) (json.RawMessage, error) {
			if err, ok := c.snap.(error); ok {
				return nil, err
			}
			return json.Marshal(obj{"snapshot": c.snap})
		}
		if _, err := RemoveWorktree(rpc, nil, c.own, d); err == nil || !strings.HasPrefix(err.Error(), c.why) {
			t.Errorf("%s: %v", c.name, err)
		}
	}
}
