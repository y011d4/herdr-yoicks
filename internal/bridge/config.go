package bridge

// The bridge's configuration, a port of server/config.ts: config.json in
// $HERDR_PLUGIN_CONFIG_DIR, overridden by environment variables.

import (
	"encoding/json"
	"errors"
	"io/fs"
	"maps"
	"os"
	"os/user"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
)

// osHomedir is Node's os.homedir(): $HOME when set (even empty), else the passwd entry.
func osHomedir() string {
	if home, ok := os.LookupEnv("HOME"); ok {
		return home
	}
	if u, err := user.Current(); err == nil {
		return u.HomeDir
	}
	return ""
}

// configFilePath is config.json's path: in herdr's config dir for the plugin ("" without one).
func configFilePath() string {
	if dir := os.Getenv("HERDR_PLUGIN_CONFIG_DIR"); dir != "" {
		return filepath.Join(dir, "config.json")
	}
	return ""
}

// envFilePath is env.json's path, beside config.json ("" without one): the Homes' env, by Home name,
// `{"work": {"CLAUDE_CONFIG_DIR": "~/.config/claude/work", "GH_TOKEN": "…"}}`. The app writes every Home's env
// there, never into config.json, so config.json can be shared or shown without a secret in it. A Home's
// env as config.json wrote it before (`orchestrators[].env`) is read still; env.json's value wins where both
// have one (mergeEnvFile), and the app's next save of the Homes moves it over (ConfigEdit.apply).
func envFilePath(configFile string) string {
	if configFile == "" {
		return ""
	}
	return filepath.Join(filepath.Dir(configFile), "env.json")
}

// mergeEnvFile lays env.json's object (envs: Home name → its variables) over the env of config.json's
// entries (file), env.json's value winning a variable both have. A name config.json has no entry for is
// no Home: nothing to merge it into.
func mergeEnvFile(file, envs map[string]any) {
	entries, _ := file["orchestrators"].([]any)
	for _, e := range entries {
		entry, _ := e.(map[string]any)
		name, _ := entry["name"].(string)
		vars, ok := envs[name].(map[string]any)
		if entry == nil || !ok {
			continue
		}
		env, _ := entry["env"].(map[string]any)
		merged := map[string]any{}
		maps.Copy(merged, env)
		maps.Copy(merged, vars)
		entry["env"] = merged
	}
}

// tightenConfig takes group's and others' access to config.json and env.json away, with a log line: they
// may hold a Home's secrets (its env), and one made by hand, or replaced by a script, is 0644 under the
// usual umask. A save from the app writes 0600 already (saveText); this is the bridge's start and each
// minute. Only a regular file: a symlink's target is the user's own, as for a save.
func tightenConfig(configFile string) {
	for _, path := range []string{configFile, envFilePath(configFile)} {
		info, err := os.Lstat(path)
		if err != nil || !info.Mode().IsRegular() || info.Mode().Perm()&0o077 == 0 {
			continue
		}
		mode := info.Mode().Perm() &^ 0o077
		if err := os.Chmod(path, mode); err != nil {
			logf("[config] %s is readable by others (%04o), and could not be made %04o: %s", path, info.Mode().Perm(), mode, err)
			continue
		}
		logf("[config] %s was %04o: now %04o (it may hold a Home's secrets)", path, info.Mode().Perm(), mode)
	}
}

// readFileConfig is the file at path as a JSON object: nil without one, and (ok false) for one
// that can't be read or isn't a JSON object.
func readFileConfig(path string) (file map[string]any, ok bool) {
	if path == "" {
		return nil, true
	}
	b, err := os.ReadFile(path)
	if errors.Is(err, fs.ErrNotExist) {
		return nil, true
	}
	if err != nil || json.Unmarshal(b, &file) != nil || file == nil {
		return nil, false
	}
	return file, true
}

// loadFileConfig is config.json with env.json's env merged in, as the bridge starts on it.
func loadFileConfig() map[string]any {
	file, _ := readFileConfig(configFilePath())
	envs, _ := readFileConfig(envFilePath(configFilePath())) // one that can't be read: Serve doesn't start
	mergeEnvFile(file, envs)
	return file
}

// dataDir is where the plugin keeps its data, the orchestrators' dirs among it.
func dataDir(home string) string {
	return filepath.Join(firstNonEmpty(os.Getenv("XDG_DATA_HOME"), filepath.Join(home, ".local", "share")), "herdr-yoicks")
}

// nonEmpty is v as a string when it is one with more than white space.
func nonEmpty(v any) (string, bool) {
	s, ok := v.(string)
	return s, ok && jsTrim(s) != ""
}

// expandHome trims v and expands a leading ~ (alone or before a /) to home.
func expandHome(v, home string) string {
	v = jsTrim(v)
	if v == "~" || strings.HasPrefix(v, "~/") {
		return home + v[1:]
	}
	return v
}

// modeTold: the orchestrators whose "mode" the log already has (parseOrchestrators); prWatchTold:
// the log has the obsolete "pr_watch" (configFrom). Once per bridge: the file is read each minute.
var (
	modeMu      sync.Mutex
	modeTold    = map[string]bool{}
	prWatchTold sync.Once
)

var (
	orchestratorNameRE = regexp.MustCompile(`^[A-Za-z0-9_-]+$`)
	envNameRE          = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_]*$`)
)

// parseOrchestrators reads config `orchestrators: [{ name, label?, env?, repos? }]`, in order. Each
// has its own dir, <data>/homes/<name> (homes.go), and runs as the bridge's own child
// process (headless.go) with its env (string values; a leading ~ is expanded, so
// "CLAUDE_CONFIG_DIR": "~/.config/claude/work" works). Malformed entries and repeated names
// are dropped. With none left, there is one orchestrator named default. An entry's "mode" is
// no longer read (every one runs headless; "tui" is gone): one other than "headless" is told
// once, in the bridge's log, and runs headless all the same.
func parseOrchestrators(raw any, home, data string) []OrchestratorDef {
	modeMu.Lock()
	defer modeMu.Unlock()
	var out []OrchestratorDef
	entries, _ := raw.([]any)
	for _, e := range entries {
		entry, _ := e.(map[string]any)
		// name is a dir name and goes into the app's #/home/<name> route: keep it a plain slug
		name, ok := nonEmpty(entry["name"])
		if !ok || !orchestratorNameRE.MatchString(name) || slices.ContainsFunc(out, func(o OrchestratorDef) bool { return o.Name == name }) {
			continue
		}
		vars := map[string]string{}
		env, _ := entry["env"].(map[string]any)
		for k, v := range env {
			if s, ok := v.(string); ok && envNameRE.MatchString(k) {
				vars[k] = expandHome(s, home)
			}
		}
		label := name
		if l, ok := nonEmpty(entry["label"]); ok {
			label = jsTrim(l)
		}
		var repos []string // absolute paths, each once; any other is dropped
		list, _ := entry["repos"].([]any)
		for _, r := range list {
			if s, ok := r.(string); ok {
				if p := filepath.Clean(expandHome(s, home)); strings.HasPrefix(p, "/") && !slices.Contains(repos, p) {
					repos = append(repos, p)
				}
			}
		}
		// once per bridge: the file is read again each minute (configview.go)
		if mode, set := entry["mode"]; set && mode != "headless" && !modeTold[name] {
			modeTold[name] = true
			shown, _ := json.Marshal(mode)
			logf("[config] orchestrator %s: \"mode\": %s is no longer read: it runs headless, as every Home does", name, shown)
		}
		out = append(out, homeDef(OrchestratorDef{Name: name, Label: label, Env: vars, Repos: repos}, data))
	}
	if len(out) > 0 {
		return out
	}
	return []OrchestratorDef{homeDef(OrchestratorDef{Name: "default", Env: map[string]string{}}, data)}
}

// jsParseInt is parseInt(s, 10), or -1 for NaN and for a number too big for an int:
// as a port, Node refuses to listen on those too.
func jsParseInt(s string) int {
	s = strings.TrimLeftFunc(s, isJSSpace)
	neg := strings.HasPrefix(s, "-")
	if neg || strings.HasPrefix(s, "+") {
		s = s[1:]
	}
	end := 0
	for end < len(s) && '0' <= s[end] && s[end] <= '9' {
		end++
	}
	n, err := strconv.Atoi(s[:end])
	if err != nil {
		return -1
	}
	if neg {
		return -n
	}
	return n
}

func loadConfig() Config { return configFrom(loadFileConfig()) }

// configFrom is the configuration a config.json gives (file: its object, nil for none), with the
// environment's overrides.
func configFrom(file map[string]any) Config {
	home := osHomedir()

	fileHost, _ := file["host"].(string)
	port := 8390
	if v := os.Getenv("HERDR_YOICKS_PORT"); v != "" {
		port = jsParseInt(v)
	} else if f, ok := file["port"].(float64); ok {
		// a fraction stays unusable, as it is for Node: -1
		if port = int(f); float64(port) != f {
			port = -1
		}
	}
	var notifyURL, publicURL *string
	if s, ok := file["notify_url"].(string); ok {
		notifyURL = &s
	}
	if s, ok := nonEmpty(file["public_url"]); ok {
		u := strings.TrimRight(jsTrim(s), "/")
		publicURL = &u
	}
	orchestrators := parseOrchestrators(file["orchestrators"], home, dataDir(home))
	if _, set := file["pr_watch"]; set { // the PR watch is gone: a Home's schedule does it
		prWatchTold.Do(func() {
			logf(`[config] "pr_watch" is no longer read: a schedule from the PR merges template (a Home's Schedules, + Add a schedule) watches the PRs on its to-do list`)
		})
	}

	return Config{
		File:           configFilePath(),
		Host:           firstNonEmpty(os.Getenv("HERDR_YOICKS_HOST"), fileHost, "127.0.0.1"),
		Port:           port,
		NotifyURL:      notifyURL,
		PublicURL:      publicURL,
		StateDir:       firstNonEmpty(os.Getenv("HERDR_PLUGIN_STATE_DIR"), defaultStateDir()),
		SocketPath:     firstNonEmpty(os.Getenv("HERDR_SOCKET_PATH"), filepath.Join(home, ".config", "herdr", "herdr.sock")),
		LaunchProfiles: parseLaunchProfiles(file["launch_profiles"]),
		Orchestrators:  orchestrators,
	}
}
