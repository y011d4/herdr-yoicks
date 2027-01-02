package desk

import (
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"sync"

	"github.com/y011d4/herdr-yoicks/internal/account"
	"github.com/y011d4/herdr-yoicks/internal/model"
)

// LaunchProfile is a named, fixed way to start an agent.
type LaunchProfile struct {
	// the agent kind + fixed flags, e.g. ["claude", "--dangerously-skip-permissions"]
	Argv []string `json:"argv"`
}

// Config is the bridge's configuration: config.json in $HERDR_PLUGIN_CONFIG_DIR, with the Desks as its orchestrators,
// overridden by environment variables.
type Config struct {
	// config.json's path ("" = the bridge runs without a config dir)
	File      string
	Host      string
	Port      int
	NotifyURL *string
	PublicURL *string // externally reachable base URL (config public_url)
	StateDir  string
	// where the Desks' dirs are, desks/ in it (DataDir; "" = no Desk is read from a disk: a test's Config)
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
	// its own dir, desks/<name>/ in the data dir: everything of it is in there, its configuration too (desk.go)
	Desk string
	// its orchestrator's cwd, <Desk>/orchestrator: absolute, no trailing slash
	Dir string
	// environment it is started with (e.g. CLAUDE_CONFIG_DIR, which picks its account)
	Env map[string]string
	// why its Desk can't run: its desk.json or env.json can't be read, or parseRun can't take what it says ("" = it can).
	// Its Start is refused
	Problem string
	// its usual repositories (config repos: absolute, a leading ~ expanded), which its composer offers. Only the
	// app reads them, through GET /api/config (the file as it is now): the bridge itself never does, so no restart
	Repos []string
	// the context, in tokens, past which the bridge compacts its conversation itself (desk.json's auto_compact; internal/app's
	// autoCompact): 0 never. Read again at the minute's look and after a save from the app, so no restart
	AutoCompact int
	// its color in the app (desk.json's color: one of DeskColors, "" none): read again as AutoCompact is, so no restart
	Color string
	// how it runs, written by hand in its desk.json, never from the app (parseRun; a change needs a restart). AnyBilling
	// (billing: "any"): it may run on a key or another provider, so its billing isn't checked: every other Desk stays on
	// the Claude subscription. Command: what runs in place of claude, claude's arguments after its own (nil: claude).
	// Tools: the only tools it has, none of yoicks' among them (nil: yoicks' own)
	AnyBilling     bool
	Command, Tools []string
}

// DeskColors is the palette a Desk's color is one of (the app's Settings; web/style.css has a shade for each).
var DeskColors = []string{"red", "orange", "lime", "green", "cyan", "blue", "violet", "pink"}

// The bounds of a Desk's auto_compact (tokens): its default, the key's absence, and the least one besides 0 (off). After a
// compaction a Desk's context is some 20k–40k (its rules, tools and the summary), so a lower one would compact it again at
// nearly every turn's end.
const (
	DefaultAutoCompact = 150_000
	MinAutoCompact     = 50_000
)

// AutoCompactOK is whether n can be a Desk's auto_compact: 0 (off), or a whole number of tokens from MinAutoCompact on.
func AutoCompactOK(n float64) bool {
	return n == 0 || n >= MinAutoCompact && n <= 1e9 && n == float64(int(n))
}

// BillingVar is a variable that could make Claude Code bill an API key or a cloud provider instead of the subscription.
func BillingVar(k string) bool {
	return strings.HasPrefix(k, "ANTHROPIC_") || strings.HasPrefix(k, "CLAUDE_CODE_USE_") || k == "AWS_BEARER_TOKEN_BEDROCK"
}

// Refused is why d's env can't run headless ("" = it can): a billing variable (but with AnyBilling), a home of its own
// (the child would read that home's settings and keep its transcripts there, while the checks, the account and the chat
// read the bridge's), or a relative CLAUDE_CONFIG_DIR (the same split: the child takes it from its dir, the bridge from
// its own; the app writes only paths from / or ~/). kind is its warning's: billing or env.
func (d OrchestratorDef) Refused() (kind, message string) {
	if d.Problem != "" { // its Desk's files can't be read: its env (its account), or how it runs, unknown
		return "env", d.Problem
	}
	var billing, home []string
	for k := range d.Env {
		if BillingVar(k) && !d.AnyBilling {
			billing = append(billing, k)
		} else if k == "HOME" || k == "XDG_CONFIG_HOME" {
			home = append(home, k)
		}
	}
	slices.Sort(billing)
	slices.Sort(home)
	switch {
	case len(billing) > 0:
		return "billing", fmt.Sprintf("its env sets %s: a headless orchestrator never runs with billing or auth variables", strings.Join(billing, ", "))
	case len(home) > 0:
		return "env", fmt.Sprintf("its env sets %s: a headless orchestrator runs in the bridge's home (pick its account with CLAUDE_CONFIG_DIR)", strings.Join(home, ", "))
	case d.Env["CLAUDE_CONFIG_DIR"] != "" && !filepath.IsAbs(d.Env["CLAUDE_CONFIG_DIR"]):
		// the child would take it from its own dir, the bridge (its account, transcript and checks) from the bridge's
		return "env", "its CLAUDE_CONFIG_DIR is a relative path: give a directory's path starting with / or ~/"
	}
	return "", ""
}

// DefaultProfiles are the launch profiles config.json needn't set, in the order ProfileOrder gives.
var DefaultProfiles = map[string]LaunchProfile{
	"claude":   {Argv: []string{"claude"}},
	"codex":    {Argv: []string{"codex"}},
	"opencode": {Argv: []string{"opencode"}},
}

// ProfileOrder is DefaultProfiles' order.
var ProfileOrder = []string{"claude", "codex", "opencode"}

func normalizeProfile(raw any) (LaunchProfile, bool) {
	entry, ok := raw.(map[string]any)
	if !ok {
		return LaunchProfile{}, false
	}
	list, ok := entry["argv"].([]any)
	if !ok || len(list) == 0 {
		return LaunchProfile{}, false
	}
	argv := make([]string, len(list))
	for i, a := range list {
		if argv[i], ok = a.(string); !ok {
			return LaunchProfile{}, false
		}
	}
	return LaunchProfile{Argv: argv}, true
}

// ParseProfiles merges config.json `launch_profiles` over the built-in defaults. A well-formed entry (non-empty string
// argv) is added or overrides a default; malformed entries are dropped, so a bad config never removes the defaults.
func ParseProfiles(raw any) map[string]LaunchProfile {
	merged := make(map[string]LaunchProfile, len(DefaultProfiles))
	for k, v := range DefaultProfiles {
		merged[k] = v
	}
	entries, _ := raw.(map[string]any)
	for key, value := range entries {
		// prototype-chain names are never profiles
		if key == "__proto__" || key == "constructor" || key == "prototype" {
			continue
		}
		if profile, ok := normalizeProfile(value); ok {
			merged[key] = profile
		}
	}
	return merged
}

// PluginID is the plugin's id in herdr, which names its state and config dirs.
const PluginID = "y011d4.yoicks"

// DefaultStateDir is where herdr keeps this plugin's state (what it passes as HERDR_PLUGIN_STATE_DIR), also when yoicks
// runs outside herdr.
func DefaultStateDir() string { return stateDirIn(os.Getenv("XDG_STATE_HOME"), account.Home()) }

func stateDirIn(xdgState, home string) string {
	return filepath.Join(model.FirstNonEmpty(xdgState, filepath.Join(home, ".local", "state")), "herdr", "plugins", PluginID)
}

func configFilePath() string {
	if dir := os.Getenv("HERDR_PLUGIN_CONFIG_DIR"); dir != "" {
		return filepath.Join(dir, "config.json")
	}
	return ""
}

// Tighten takes group's and others' access to config.json, the data dir, its desks/ and removed/, and each Desk's dir,
// desk.json and env.json away, with a log line: env.json holds the Desk's secrets, and one made by hand, or replaced by a
// script, is 0644 under the usual umask (a dir made before the bridge made them 0700, 0755). A save from the app writes
// 0600 already (fsx.SaveText); this is the bridge's start and each minute. Only a regular file or dir: a symlink's
// target is the user's own, as for a save. A chmod that fails (a file of another user's, a filesystem that refuses it)
// is told once, not each minute: again only for another error or another file in its place, or after the file was tight.
func Tighten(configFile, data string) {
	paths := []string{configFile}
	if data != "" {
		paths = append(paths, data, filepath.Join(data, "desks"), filepath.Join(data, "removed"))
	}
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
				Logf("[config] %s is readable by others (%04o), and could not be made %04o: %s", path, info.Mode().Perm(), mode, err)
			}
			continue
		}
		delete(chmodTold, path)
		Logf("[config] %s was %04o: now %04o (it may hold a Desk's secrets)", path, info.Mode().Perm(), mode)
	}
}

// chmodTold: each path whose failed chmod the log has, the file (its inode and time, which a file put in its place under
// a freed inode doesn't share) and the error (Tighten): another file or another error is told again. chmod is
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

// DataDir is where the plugin keeps its data, the Desks' dirs among it.
func DataDir(home string) string { return dataDirIn(os.Getenv("XDG_DATA_HOME"), home) }

func dataDirIn(xdgData, home string) string {
	return filepath.Join(model.FirstNonEmpty(xdgData, filepath.Join(home, ".local", "share")), "herdr-yoicks")
}

// nonEmpty is v as a string when it is one with more than white space.
func nonEmpty(v any) (string, bool) {
	s, ok := v.(string)
	return s, ok && model.JSTrim(s) != ""
}

// expandHome trims v and expands a leading ~ (alone or before a /) to home.
func expandHome(v, home string) string {
	v = model.JSTrim(v)
	if v == "~" || strings.HasPrefix(v, "~/") {
		return home + v[1:]
	}
	return v
}

var (
	nameRE    = regexp.MustCompile(`^[A-Za-z0-9_-]+$`)
	envNameRE = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_]*$`)
	hashRE    = regexp.MustCompile(`^[0-9a-f]{64}$`) // a schedule.CommandHash
	toolRE    = regexp.MustCompile(`^[A-Za-z][A-Za-z0-9_-]*$`)
)

// parseRun reads how a Desk runs from its entry (desk.json): `billing`, `command` and `tools`, each as OrchestratorDef has
// it. problem is why one can't be taken ("" = all can): a Desk whose owner meant something else by it never starts as if
// the key weren't there.
func parseRun(entry map[string]any, home string) (anyBilling bool, command, tools []string, problem string) {
	no := func(key, want string) {
		problem = model.FirstNonEmpty(problem, fmt.Sprintf("its desk.json's %q must be %s. Fix it at the PC, or take the key out", key, want))
	}
	words := func(key, want string, ok func(i int, s string) bool) (out []string) {
		raw, there := entry[key]
		list, _ := raw.([]any)
		for i, v := range list {
			s, _ := v.(string)
			if !ok(i, s) {
				out = nil
				break
			}
			out = append(out, s)
		}
		if there && len(out) == 0 {
			no(key, want)
		}
		return out
	}
	if b, there := entry["billing"]; there {
		if anyBilling = b == "any"; !anyBilling {
			no("billing", `"any"`)
		}
	}
	command = words("command", "a list of words, none empty, its program first: a name on PATH, or a path starting with / or ~/", func(i int, s string) bool {
		return s != "" && (i > 0 || !strings.Contains(s, "/") || dirPath(s))
	})
	for i, s := range command {
		if strings.HasPrefix(s, "~") {
			command[i] = expandHome(s, home)
		}
	}
	tools = words("tools", `a list of tools' names, as "WebFetch" or "mcp__<server>__<tool>", none of yoicks' own`, func(_ int, s string) bool {
		return toolRE.MatchString(s) && !strings.HasPrefix(s, "mcp__yoicks__")
	})
	return anyBilling, command, tools, problem
}

// parseOrchestrators reads config `orchestrators: [{ name, label?, env?, repos?, auto_compact?, color?, billing?,
// command?, tools? }]`, in order: the Desks, as withDesks puts them there. Each has its own dir, <data>/desks/<name>, and
// runs as the bridge's own child process with its env (string values; a leading ~ is expanded, so "CLAUDE_CONFIG_DIR": "~/.config/claude/work" works). Malformed entries and
// repeated names are dropped. With none left, there is one orchestrator named default.
func parseOrchestrators(raw any, home, data string) []OrchestratorDef {
	var out []OrchestratorDef
	entries, _ := raw.([]any)
	for _, e := range entries {
		entry, _ := e.(map[string]any)
		// name is a dir name and goes into the app's #/desk/<name> route: keep it a plain slug
		name, ok := nonEmpty(entry["name"])
		if !ok || !nameRE.MatchString(name) || slices.ContainsFunc(out, func(o OrchestratorDef) bool { return o.Name == name }) {
			continue
		}
		problem, _ := entry["env"].(unreadable) // its files can't be read: never started (Refused)
		vars := map[string]string{}
		env, _ := entry["env"].(map[string]any)
		for k, v := range env {
			if s, ok := v.(string); ok && envNameRE.MatchString(k) {
				vars[k] = expandHome(s, home)
			}
		}
		label := name
		if l, ok := nonEmpty(entry["label"]); ok {
			label = model.JSTrim(l)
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
		autoCompact := DefaultAutoCompact // a value it can't take: the default
		if n, ok := entry["auto_compact"].(float64); ok && AutoCompactOK(n) {
			autoCompact = int(n)
		}
		color, _ := entry["color"].(string)
		if !slices.Contains(DeskColors, color) {
			color = ""
		}
		anyBilling, command, tools, wrong := parseRun(entry, home)
		out = append(out, OrchestratorDef{Name: name, Label: label, Env: vars, Repos: repos, AutoCompact: autoCompact, Color: color,
			AnyBilling: anyBilling, Command: command, Tools: tools, Problem: model.FirstNonEmpty(string(problem), wrong)}.In(data))
	}
	if len(out) > 0 {
		return out
	}
	return []OrchestratorDef{OrchestratorDef{Name: "default", Env: map[string]string{}, AutoCompact: DefaultAutoCompact}.In(data)}
}

// Load is the configuration the bridge starts on: config.json with the Desks as its orchestrators (WithDesks).
func Load() Config {
	file, _ := readFileConfig(configFilePath())
	return ConfigFrom(WithDesks(file))
}

// ConfigFrom is the configuration a config.json gives (file: its object, nil for none), with the
// environment's overrides.
func ConfigFrom(file map[string]any) Config {
	home := account.Home()

	fileHost, _ := file["host"].(string)
	port := 8390
	if v := os.Getenv("HERDR_YOICKS_PORT"); v != "" {
		port = model.JSParseInt(v)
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
		u := strings.TrimRight(model.JSTrim(s), "/")
		publicURL = &u
	}
	data := DataDir(home)
	orchestrators := parseOrchestrators(file["orchestrators"], home, data)

	return Config{
		File:           configFilePath(),
		Host:           model.FirstNonEmpty(os.Getenv("HERDR_YOICKS_HOST"), fileHost, "127.0.0.1"),
		Port:           port,
		NotifyURL:      notifyURL,
		PublicURL:      publicURL,
		StateDir:       model.FirstNonEmpty(os.Getenv("HERDR_PLUGIN_STATE_DIR"), DefaultStateDir()),
		DataDir:        data,
		SocketPath:     model.FirstNonEmpty(os.Getenv("HERDR_SOCKET_PATH"), filepath.Join(home, ".config", "herdr", "herdr.sock")),
		LaunchProfiles: ParseProfiles(file["launch_profiles"]),
		Orchestrators:  orchestrators,
	}
}

// Fenced is where no worker starts (internal/worker's StartOwn): every Desk's CLAUDE_CONFIG_DIR and CODEX_HOME, c's and
// those on disk now (one added since the bridge started), and the plugin's own config, state and data dirs.
func (c Config) Fenced() []string { return c.fenced(account.Home()) }

// FenceVars is what FencedUnder reads of an environment.
var FenceVars = []string{"HOME", "XDG_CONFIG_HOME", "XDG_STATE_HOME", "XDG_DATA_HOME", "HERDR_PLUGIN_CONFIG_DIR", "HERDR_PLUGIN_STATE_DIR"}

// FencedUnder is Fenced where environment env (FenceVars by name, an unset one absent; no HOME: ours) puts the plugin:
// its config dir (HERDR_PLUGIN_CONFIG_DIR, else herdr's default), state and data dirs, the Desks there, and that home's
// ~/.claude and ~/.codex. The CLI adds it for its claude's environment (account.CallerEnv) to its own Fenced, so a
// variable set on its command line can only add to the fence.
func FencedUnder(env map[string]string) []string {
	home := model.FirstNonEmpty(env["HOME"], account.Home())
	config := model.FirstNonEmpty(env["HERDR_PLUGIN_CONFIG_DIR"],
		filepath.Join(model.FirstNonEmpty(env["XDG_CONFIG_HOME"], filepath.Join(home, ".config")), "herdr", "plugins", "config", PluginID))
	c := Config{
		File:     filepath.Join(config, "config.json"),
		StateDir: model.FirstNonEmpty(env["HERDR_PLUGIN_STATE_DIR"], stateDirIn(env["XDG_STATE_HOME"], home)),
		DataDir:  dataDirIn(env["XDG_DATA_HOME"], home),
	}
	return append(c.fenced(home), filepath.Join(home, ".claude"), filepath.Join(home, ".codex"))
}

// fenced is Fenced with home as the Desks' ~.
func (c Config) fenced(home string) []string {
	var out []string
	file, _, _, _ := DiskConfig(c.File, c.DataDir)
	for _, d := range append(c.Orchestrators, parseOrchestrators(file["orchestrators"], home, c.DataDir)...) {
		out = append(out, d.Env["CLAUDE_CONFIG_DIR"], d.Env["CODEX_HOME"])
	}
	if c.File != "" {
		out = append(out, filepath.Dir(c.File))
	}
	return slices.DeleteFunc(append(out, c.StateDir, c.DataDir), func(s string) bool { return s == "" })
}
