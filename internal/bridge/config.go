package bridge

// The bridge's configuration: config.json in
// $HERDR_PLUGIN_CONFIG_DIR, overridden by environment variables.

import (
	"encoding/json"
	"errors"
	"io/fs"
	"os"
	"os/user"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
)

// LaunchProfile is a named, fixed way to start an agent.
type LaunchProfile struct {
	// the agent kind + fixed flags, e.g. ["claude", "--dangerously-skip-permissions"]
	Argv []string `json:"argv"`
}

// Config is the bridge's configuration.
type Config struct {
	// config.json's path ("" = the bridge runs without a config dir)
	File      string
	Host      string
	Port      int
	NotifyURL *string
	PublicURL *string // externally reachable base URL (config public_url)
	StateDir  string
	// where the Desks' dirs are, desks/ in it (dataDir; "" = no Desk is read from a disk: a test's Config)
	DataDir        string
	SocketPath     string
	LaunchProfiles map[string]LaunchProfile
	Orchestrators  []OrchestratorDef
}

// OrchestratorDef is a configured orchestrator.
type OrchestratorDef struct {
	// stable id, used in the app's #/desk/<name> route
	Name string
	// shown as the Desk title; "" = fall back to the workspace label
	Label string
	// its own dir, desks/<name>/ in the data dir: everything of it is in there, its configuration too (desks.go)
	Desk string
	// its orchestrator's cwd, <Desk>/orchestrator: absolute, no trailing slash
	Dir string
	// environment it is started with (e.g. CLAUDE_CONFIG_DIR, which picks its account)
	Env map[string]string
	// why its Desk can't run: its desk.json or env.json can't be read ("" = it can). Its Start is refused
	Problem string
	// its usual repositories (config repos: absolute, a leading ~ expanded), which its composer offers. Only the
	// app reads them, through GET /api/config (the file as it is now): the bridge itself never does, so no restart
	Repos []string
}

// osHomedir is $HOME when set (even empty), else the passwd entry.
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

// tightenConfig takes group's and others' access to config.json and to each Desk's dir, desk.json and env.json away,
// with a log line: env.json holds the Desk's secrets, and one made by hand, or replaced by a script, is 0644 under the
// usual umask. A save from the app writes 0600 already (saveText); this is the bridge's start and each minute. Only a
// regular file or dir: a symlink's target is the user's own, as for a save. A chmod that fails (a file of another
// user's, a filesystem that refuses it) is told once, not each minute: again only for another error or another file
// in its place, or after the file was tight.
func tightenConfig(configFile, data string) {
	paths := []string{configFile}
	for _, d := range readDesks(data, nil) {
		dir := filepath.Join(data, "desks", d.name)
		paths = append(paths, dir, filepath.Join(dir, "desk.json"), filepath.Join(dir, "env.json"))
	}
	chmodMu.Lock()
	defer chmodMu.Unlock()
	for _, path := range paths {
		info, err := os.Lstat(path)
		if err != nil {
			if errors.Is(err, fs.ErrNotExist) {
				delete(chmodTold, path)
			}
			continue
		}
		if !(info.Mode().IsRegular() || info.IsDir()) || info.Mode().Perm()&0o077 == 0 {
			delete(chmodTold, path)
			continue
		}
		mode := info.Mode().Perm() &^ 0o077
		if err := chmod(path, mode); err != nil {
			if t, ok := chmodTold[path]; !ok || t.err != err.Error() || !os.SameFile(t.file, info) || !t.file.ModTime().Equal(info.ModTime()) {
				chmodTold[path] = chmodFail{info, err.Error()}
				logf("[config] %s is readable by others (%04o), and could not be made %04o: %s", path, info.Mode().Perm(), mode, err)
			}
			continue
		}
		delete(chmodTold, path)
		logf("[config] %s was %04o: now %04o (it may hold a Desk's secrets)", path, info.Mode().Perm(), mode)
	}
}

// chmodTold: each path whose failed chmod the log has, the file (its inode and time, which a file put in its place under
// a freed inode doesn't share) and the error (tightenConfig): another file or another error is told again. chmod is
// os.Chmod but in tests.
type chmodFail struct {
	file os.FileInfo
	err  string
}

var (
	chmodMu   sync.Mutex
	chmodTold = map[string]chmodFail{}
	chmod     = os.Chmod
)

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

// loadFileConfig is config.json with the Desks as its orchestrators (withDesks), as the bridge starts on it.
func loadFileConfig() map[string]any {
	file, _ := readFileConfig(configFilePath())
	return withDesks(file, readDesks(dataDir(osHomedir()), deskOrder(file)))
}

// dataDir is where the plugin keeps its data, the Desks' dirs among it.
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

var (
	orchestratorNameRE = regexp.MustCompile(`^[A-Za-z0-9_-]+$`)
	envNameRE          = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_]*$`)
)

// parseOrchestrators reads config `orchestrators: [{ name, label?, env?, repos? }]`, in order: the Desks, as withDesks
// puts them there (desks.go). Each has its own dir, <data>/desks/<name>, and runs as the bridge's own child
// process (headless.go) with its env (string values; a leading ~ is expanded, so
// "CLAUDE_CONFIG_DIR": "~/.config/claude/work" works). Malformed entries and repeated names
// are dropped. With none left, there is one orchestrator named default.
func parseOrchestrators(raw any, home, data string) []OrchestratorDef {
	var out []OrchestratorDef
	entries, _ := raw.([]any)
	for _, e := range entries {
		entry, _ := e.(map[string]any)
		// name is a dir name and goes into the app's #/desk/<name> route: keep it a plain slug
		name, ok := nonEmpty(entry["name"])
		if !ok || !orchestratorNameRE.MatchString(name) || slices.ContainsFunc(out, func(o OrchestratorDef) bool { return o.Name == name }) {
			continue
		}
		problem, _ := entry["env"].(deskProblem) // its files can't be read: never started (refusedEnv)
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
		out = append(out, deskDef(OrchestratorDef{Name: name, Label: label, Env: vars, Repos: repos, Problem: string(problem)}, data))
	}
	if len(out) > 0 {
		return out
	}
	return []OrchestratorDef{deskDef(OrchestratorDef{Name: "default", Env: map[string]string{}}, data)}
}

// jsParseInt is parseInt(s, 10), or -1 for NaN and for a number too big for an int.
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
		// a fraction stays unusable: -1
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
	data := dataDir(home)
	orchestrators := parseOrchestrators(file["orchestrators"], home, data)

	return Config{
		File:           configFilePath(),
		Host:           firstNonEmpty(os.Getenv("HERDR_YOICKS_HOST"), fileHost, "127.0.0.1"),
		Port:           port,
		NotifyURL:      notifyURL,
		PublicURL:      publicURL,
		StateDir:       firstNonEmpty(os.Getenv("HERDR_PLUGIN_STATE_DIR"), defaultStateDir()),
		DataDir:        data,
		SocketPath:     firstNonEmpty(os.Getenv("HERDR_SOCKET_PATH"), filepath.Join(home, ".config", "herdr", "herdr.sock")),
		LaunchProfiles: parseLaunchProfiles(file["launch_profiles"]),
		Orchestrators:  orchestrators,
	}
}
