package bridge

// Which Codex home a Codex worker runs on. Codex (a launch profile whose argv[0], herdr's
// agent kind, is `codex`) keeps its login in CODEX_HOME, default ~/.codex: with one for
// all, every Desk's Codex workers would share one ChatGPT login, and one account's code
// would go to another's. So a Claude account (account.go) has its own Codex home, the
// CODEX_HOME set beside its CLAUDE_CONFIG_DIR: in its Desk's env (config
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
	"regexp"
	"strconv"
	"strings"
)

// codexHomeDir is the dir a CODEX_HOME value names, for telling two apart: the value as
// written but for slashes at its end; unset, Codex's default, <home>/.codex (home "": ours).
// Nothing is cleaned or resolved: a `..` after a symlink would then name another dir than
// the one Codex runs on. So two spellings of one dir count as two, and a refusal names both.
func codexHomeDir(value, home string) string {
	if value != "" {
		return firstNonEmpty(strings.TrimRight(value, "/"), "/")
	}
	if home == "" {
		home = osHomedir()
	}
	return strings.TrimRight(home, "/") + "/.codex"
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
// one read of its foreground process's environment: a read that fails gives neither ("",
// ""), so what refuses an unknown account covers both. With no HOME of its own its default is
// in ours (the user's, where Codex looks then). A relative CODEX_HOME comes as written: Codex
// takes that from the cwd it started in, so it is never the one a start wanted, and a Clear
// refuses it (withCodexHome).
func paneHomes(rpc Rpc, paneID string) (account, codexHome string, err error) {
	fg, shell, err := paneProcessInfo(rpc, paneID)
	if err != nil || fg == 0 || fg == shell {
		return "", "", err
	}
	env := pidEnv(fg, "CLAUDE_CONFIG_DIR", "CODEX_HOME", "HOME")
	if env == nil {
		return "", "", nil
	}
	return projectsRootOf(env), codexHomeDir(env["CODEX_HOME"], env["HOME"]), nil
}

// isCodex says an agent is Codex (herdr's agent kind).
func isCodex(a *AgentInfo) bool { return a.Name != nil && *a.Name == "codex" }

// paneCodexModel is a Codex pane's model as it was started ("" when nothing says): the -m/--model
// its process was given, else the top-level `model` of the config.toml in the Codex home it runs
// on; none where a profile or a -c override may choose another. Not its rollout's turn_context:
// Codex 0.172's TUI runs its session in its Codex home's shared app-server daemon, which writes
// the rollout and runs herdr's session hook without the pane's env, so herdr gives the pane no
// session and nothing ties it to its rollout (checked live).
// ponytail: a /model switch and a repository's .codex/config.toml aren't seen; read the rollout's
// last turn_context once herdr reports a herdr:codex session.
func paneCodexModel(rpc Rpc, paneID string) (string, error) {
	fg, shell, err := paneProcessInfo(rpc, paneID)
	if err != nil || fg == 0 || fg == shell {
		return "", err
	}
	argv, _ := os.ReadFile("/proc/" + strconv.Itoa(fg) + "/cmdline")
	if m, other := codexArgModel(strings.Split(string(argv), "\x00")); m != "" || other {
		return m, nil
	}
	env := pidEnv(fg, "CODEX_HOME", "HOME")
	if env == nil {
		return "", nil
	}
	home := codexHomeDir(env["CODEX_HOME"], env["HOME"])
	if !filepath.IsAbs(home) { // relative to the cwd Codex started in, not ours
		return "", nil
	}
	text, _ := os.ReadFile(filepath.Join(home, "config.toml"))
	return codexConfigModel(string(text)), nil
}

// codexArgModel is the model a Codex command line names with -m/--model ("" for none), and
// whether it picks a profile or sets the model or profile with -c, so the config's may not hold.
func codexArgModel(argv []string) (model string, other bool) {
	// value is argv[i]'s value as that option, in each form clap takes: -x v, -xv, -x=v,
	// --long v, --long=v
	value := func(i int, short, long string) (string, bool) {
		a, next := argv[i], ""
		if i+1 < len(argv) {
			next = argv[i+1]
		}
		if a == short || a == long {
			return next, true
		}
		if v, ok := strings.CutPrefix(a, long+"="); ok {
			return v, true
		}
		if v, ok := strings.CutPrefix(a, short); ok && !strings.HasPrefix(a, "--") {
			return strings.TrimPrefix(v, "="), true
		}
		return "", false
	}
	setsModel := func(kv string) bool { // a -c value: key=value
		k, _, ok := strings.Cut(kv, "=")
		k = strings.TrimSpace(k)
		return ok && (k == "model" || k == "profile")
	}
	for i := range argv {
		if v, ok := value(i, "-m", "--model"); ok {
			return v, true
		}
		if _, ok := value(i, "-p", "--profile"); ok {
			other = true
		}
		if v, ok := value(i, "-c", "--config"); ok && setsModel(v) {
			other = true
		}
	}
	return "", other
}

var codexModelRe = regexp.MustCompile(`^(model|profile)\s*=\s*(?:"([^"]*)"|'([^']*)')`)

// codexConfigModel is a Codex config.toml's top-level `model` ("" for none, or where a top-level
// `profile` picks a table that may set another): a line before its first table.
func codexConfigModel(text string) string {
	model := ""
	for _, line := range strings.Split(text, "\n") {
		line = strings.TrimSpace(line)
		if strings.HasPrefix(line, "[") {
			break
		}
		if m := codexModelRe.FindStringSubmatch(line); m != nil {
			if m[1] == "profile" {
				return ""
			}
			model = m[2] + m[3]
		}
	}
	return model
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
			"Set CODEX_HOME beside its CLAUDE_CONFIG_DIR (its Desk's env.json, or the direnv .envrc over %s), "+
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
// nothing was read) joins its env as CODEX_HOME unless it is Codex's default,
// which stays unset. A CODEX_HOME envFor sets itself stays. A relative one refuses the
// Clear: which dir it names went with the cwd the old agent started in.
func withCodexHome(home *string, envFor func(oldPaneID string) (map[string]string, error)) func(string) (map[string]string, error) {
	return func(oldPaneID string) (map[string]string, error) {
		env, err := envFor(oldPaneID)
		if err != nil || *home == "" {
			return env, err
		}
		if !filepath.IsAbs(*home) {
			return nil, &LifecycleError{Status: 409, Code: "account_unknown", Message: "this agent's CODEX_HOME is a relative path, so it was left as is"}
		}
		if *home == codexHomeDir("", "") {
			return env, nil
		}
		kept := map[string]string{"CODEX_HOME": *home}
		maps.Copy(kept, env)
		return kept, nil
	}
}
