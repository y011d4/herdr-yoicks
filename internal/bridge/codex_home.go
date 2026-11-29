package bridge

// Which Codex home a Codex worker runs on. Codex (a launch profile whose argv[0], herdr's
// agent kind, is `codex`) keeps its login in CODEX_HOME, default ~/.codex: with one for
// all, every Home's Codex workers would share one ChatGPT login, and one account's code
// would go to another's. So a Claude account (account.go) has its own Codex home, the
// CODEX_HOME set beside its CLAUDE_CONFIG_DIR: in its Home's env (config
// `orchestrators[].env`; for the CLI, the calling agent's environment), else in the direnv
// .envrc of the dir a worker starts in. A Codex worker is started with it, and stopped again
// when it came up on another; any other worker's new tab gets the caller's too, unchecked,
// for a codex it runs itself. The account a pane counts under stays its CLAUDE_CONFIG_DIR's,
// whatever agent runs in it: a Codex worker gets that variable too (accountEnv).

import (
	"fmt"
	"maps"
	"os"
	"path/filepath"
	"strings"
)

// codexHomeDir is the dir a CODEX_HOME value names, for telling two apart: the value as
// written but for slashes at its end (cleaned, a `..` after a symlink would name another
// dir; two spellings of one dir count as two, as accounts do); unset, Codex's default,
// <home>/.codex (home "": ours).
func codexHomeDir(value, home string) string {
	if value != "" {
		return firstNonEmpty(strings.TrimRight(value, "/"), "/")
	}
	if home == "" {
		home = osHomedir()
	}
	return absPath(filepath.Join(home, ".codex"))
}

// ownCodexHome is the caller's CODEX_HOME ("": it has none), read where ownAccount reads its
// account.
func ownCodexHome() string {
	if pid := claudeAncestor(); pid != 0 {
		return pidEnv(pid, "CODEX_HOME")["CODEX_HOME"]
	}
	return os.Getenv("CODEX_HOME")
}

// paneHomes is a pane's account (paneAccount) and the Codex home its agent runs on, from
// one look at its foreground process. The Codex home is "" when it can't be told (neither a
// CODEX_HOME nor a HOME to have the default in), and a relative CODEX_HOME as written: Codex
// takes that from the cwd it started in, so it is never the one a start wanted, and a Clear,
// which starts the replacement in that cwd, gives it on as it is.
func paneHomes(rpc Rpc, paneID string) (account, codexHome string, err error) {
	fg, shell, err := paneProcessInfo(rpc, paneID)
	if err != nil || fg == 0 || fg == shell {
		return "", "", err
	}
	env := pidEnv(fg, "CODEX_HOME", "HOME")
	if env["CODEX_HOME"] != "" || env["HOME"] != "" {
		codexHome = codexHomeDir(env["CODEX_HOME"], env["HOME"])
	}
	return projectsRootForPid(fg), codexHome, nil
}

// codexHomeFor is the CODEX_HOME to start a Codex worker with ("": none, so Codex's
// default), or why it can't be started. own is the caller's ("": it has none); place is the
// dir its shell opens in or, for a new worktree, the one its checkout goes into, already
// found to be of the caller's Claude account (defaultAccount: the one with no
// CLAUDE_CONFIG_DIR); set is what direnv exports as CODEX_HOME there (read: it could tell;
// direnvVar); worktree says its shell gets no env from herdr, so its CODEX_HOME is direnv's
// alone.
//
// The caller's own wins, else the dir's direnv one. With neither, only the default account
// starts Codex, on Codex's default: any other would run on that login without anyone having
// said so. Refused too where direnv sets another one than was chosen, and where a worktree
// would not get the chosen one.
func codexHomeFor(own string, defaultAccount bool, place, set string, read, worktree bool) (string, error) {
	want := firstNonEmpty(own, set)
	switch {
	case want == "" && !defaultAccount:
		return "", fmt.Errorf("refused: this Claude account has no Codex home, so Codex would run on the default one's login (%s). "+
			"Set CODEX_HOME beside its CLAUDE_CONFIG_DIR (its Home's env in config.json, or the direnv .envrc over %s), "+
			"and log in there once: CODEX_HOME=<dir> codex login", codexHomeDir("", ""), place)
	case want != "" && !filepath.IsAbs(want):
		return "", fmt.Errorf("refused: CODEX_HOME must be an absolute path (it is %s)", want)
	case !read && worktree:
		return "", fmt.Errorf("refused: what direnv sets in %s can't be read, and a new worktree gets its CODEX_HOME from direnv alone", place)
	case !read || codexHomeDir(set, "") == codexHomeDir(want, ""):
		return want, nil
	case set != "":
		return "", fmt.Errorf("refused: %s is not under this account's Codex home (its direnv CODEX_HOME is %s, the account's %s)", place, set, codexHomeDir(want, ""))
	case worktree:
		return "", fmt.Errorf("refused: a new worktree gets its CODEX_HOME from direnv alone, and none is set in %s: "+
			"export CODEX_HOME=%s in the .envrc over it", place, want)
	}
	return want, nil // a new tab where direnv sets none: it gets it as env
}

// withCodexHome makes a Clear's replacement start on the Codex home the old agent ran on,
// as envFor keeps its Claude account: *home (which envFor reads from the old pane; "":
// unknown) joins its env as CODEX_HOME unless it is Codex's default, which stays unset. A
// CODEX_HOME envFor sets itself stays.
func withCodexHome(home *string, envFor func(oldPaneID string) (map[string]string, error)) func(string) (map[string]string, error) {
	return func(oldPaneID string) (map[string]string, error) {
		env, err := envFor(oldPaneID)
		if err != nil || *home == "" || *home == codexHomeDir("", "") {
			return env, err
		}
		kept := map[string]string{"CODEX_HOME": *home}
		maps.Copy(kept, env)
		return kept, nil
	}
}
