package bridge

// The bridge's configuration for the app's Settings: what config.json says, key by key, with what
// must not leave the bridge masked, and the keys the running bridge hasn't taken up yet (it reads
// the file at its start only). A restart asked for from the app takes them up: the bridge ends as
// on a SIGTERM and runs itself again in the same process.

import (
	"encoding/json"
	"errors"
	"io/fs"
	"maps"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"
)

// ConfigView is GET /api/config. Its values are config.json's (what a save would edit), not the
// running bridge's: RestartNeeded names the keys where the two differ.
type ConfigView struct {
	// config.json's rev ("" = no file)
	Rev string `json:"rev"`
	// why the app can't edit the file ("" = it can): no config dir, not a regular file, not JSON
	Problem string `json:"problem"`
	// the keys whose value in the file isn't the one the bridge runs on (the State's configStale)
	RestartNeeded []string `json:"restartNeeded"`
	// what the bridge listens on now, and where each came from: env | config | default
	Listen         ConfigListen    `json:"listen"`
	PublicURL      string          `json:"publicUrl"` // "" = none
	NotifyURL      *ConfigURL      `json:"notifyUrl"` // null = none
	Canary         bool            `json:"canary"`
	Orchestrators  []ConfigDesk    `json:"orchestrators"`
	LaunchProfiles []ConfigProfile `json:"launchProfiles"`
	// the PC's time zone, as a schedule without tz runs on (an IANA name when the PC says it)
	Timezone string `json:"timezone"`
	// the bridge's home dir: the app shows a path under it from ~ (the repository picker)
	HomeDir string `json:"home"`
}

type ConfigListen struct {
	Host     string `json:"host"`
	Port     int    `json:"port"`
	HostFrom string `json:"hostFrom"`
	PortFrom string `json:"portFrom"`
}

// ConfigURL stands for a URL that is a secret (an ntfy topic's: whoever knows it reads the
// notifications): where it goes, never the URL.
type ConfigURL struct {
	Origin string `json:"origin"` // scheme://host[:port]; "" when it doesn't parse
}

// ConfigDesk is an entry of orchestrators as the bridge reads it.
type ConfigDesk struct {
	Name  string `json:"name"`
	Label string `json:"label"`
	// its env's two paths ("" = unset: the default account, no Codex home), ~ for the home
	ClaudeConfigDir string `json:"claudeConfigDir"`
	CodexHome       string `json:"codexHome"`
	// its env's other names: their values stay in the file
	OtherEnv []string `json:"otherEnv"`
	// what its Start would refuse, or what looks wrong ("" = nothing)
	Problem string `json:"problem"`
	// its schedules, in the file's order (schedule.go; never null)
	Schedules []ConfigSchedule `json:"schedules"`
	// its usual repositories, in order: absolute, a leading ~ expanded (never null). Its composer offers them
	Repos []string `json:"repos"`
	// the built-in schedules its Schedules sheet offers to start from, filled for it (scheduleTemplates)
	Templates []ScheduleTemplate `json:"templates"`
}

type ConfigProfile struct {
	Name    string   `json:"name"`
	Argv    []string `json:"argv"`
	Builtin bool     `json:"builtin"` // one of the built-in three that config.json doesn't set
}

// configKeys are the keys the bridge holds from its start, in the docs' order: a change to one
// needs a restart. (public_url and canary are read by what uses them, each time.)
func restartKeys(running, disk Config) []string {
	keys := []string{}
	add := func(changed bool, key string) {
		if changed {
			keys = append(keys, key)
		}
	}
	str := func(p *string) string {
		if p == nil {
			return ""
		}
		return *p
	}
	add(running.Host != disk.Host, "host")
	add(running.Port != disk.Port, "port")
	add(str(running.NotifyURL) != str(disk.NotifyURL), "notify_url")
	add(!slices.EqualFunc(running.Orchestrators, disk.Orchestrators, func(a, b OrchestratorDef) bool {
		// a label that is only the name: the default Desk with no entry has none, its entry (one a schedule's save makes) the name
		return a.Name == b.Name && firstNonEmpty(a.Label, a.Name) == firstNonEmpty(b.Label, b.Name) && maps.Equal(a.Env, b.Env) && a.Problem == b.Problem
	}), "orchestrators")
	add(!maps.EqualFunc(running.LaunchProfiles, disk.LaunchProfiles, func(a, b LaunchProfile) bool { return slices.Equal(a.Argv, b.Argv) }), "launch_profiles")
	return keys
}

// diskConfig is config.json and the Desks' files in data (desks.go) in one read each, so that all of an answer speaks
// of the same files: config.json's object with the Desks as its orchestrators (withDesks), their rev (revOf: "" unless
// the app can save over them), what stands in the way of editing them from the app ("" = nothing), and whether the
// bridge could start on config.json (a file that isn't there reads as an empty one; a Desk it can't read is refused
// alone). Read through a link, as the bridge reads them at its start.
func diskConfig(path, data string) (file map[string]any, rev, problem string, readable bool) {
	if path == "" {
		return withDesks(nil, readDesks(data, nil)), "", "the bridge runs without a config dir (HERDR_PLUGIN_CONFIG_DIR)", true
	}
	file, rev, problem, readable = diskJSON(path, "config.json", "the bridge would start on its defaults")
	desks := readDesks(data, deskOrder(file))
	if _, there := file["orchestrators"]; there { // an older bridge's, or written by hand: the start moves it into the Desks
		problem = firstNonEmpty(problem, `config.json has "orchestrators", which the bridge moves into its Desks' directories (desks/) when it starts: restart it`)
	}
	for _, d := range desks {
		problem = firstNonEmpty(problem, d.problem)
	}
	return withDesks(file, desks), revOf(rev, desks), problem, readable
}

// revOf is what a save from the app names (its baseRev): config.json's rev, and with it each Desk's name and its two
// files' revs, so that a change to any of them on disk, a Desk added or gone included, is a conflict.
func revOf(configRev string, desks []diskDesk) string {
	if len(desks) == 0 {
		return configRev
	}
	parts := []string{configRev}
	for _, d := range desks {
		parts = append(parts, d.name, d.deskRev, d.envRev)
	}
	return textRev([]byte(strings.Join(parts, " ")))
}

// diskJSON is one of diskConfig's files (name: as the app names it; broken: what the bridge does with one that
// isn't a JSON object).
func diskJSON(path, name, broken string) (obj map[string]any, rev, problem string, readable bool) {
	notRegular := name + " isn't a regular file (a symlink?): edit it where it lives"
	b, err := os.ReadFile(path)
	if errors.Is(err, fs.ErrNotExist) {
		if _, lerr := os.Lstat(path); lerr == nil { // a link to nothing: no file to the bridge, none for the app to make
			return nil, "", notRegular, true
		}
		return nil, "", "", true
	}
	if err != nil {
		return nil, "", name + " can't be read: " + err.Error(), false
	}
	if json.Unmarshal(b, &obj) != nil || obj == nil {
		return nil, "", name + " isn't a JSON object: " + broken + ". Fix it at the PC", false
	}
	if info, err := os.Lstat(path); err != nil || !info.Mode().IsRegular() {
		return obj, "", notRegular, true
	}
	return obj, textRev(b), "", true
}

// stale notes the keys the running bridge hasn't taken up of a config.json as read (none while the
// file can't be read: there is nothing to take up).
func (s *server) stale(file map[string]any, readable bool) []string {
	keys := []string{}
	if readable {
		keys = restartKeys(s.cfg, configFrom(file))
	}
	s.configStale.Store(&keys)
	return keys
}

// checkConfig looks at config.json again (each minute).
func (s *server) checkConfig() []string {
	file, _, _, readable := diskConfig(s.cfg.File, s.cfg.DataDir)
	return s.stale(file, readable)
}

// abbrevHome is path with the home dir as ~.
func abbrevHome(path, home string) string {
	if home != "" && (path == home || strings.HasPrefix(path, home+"/")) {
		return "~" + path[len(home):]
	}
	return path
}

// configView reads config.json for the app.
func (s *server) configView() ConfigView {
	home := osHomedir()
	file, rev, problem, readable := diskConfig(s.cfg.File, s.cfg.DataDir)
	disk := configFrom(file)
	v := ConfigView{Rev: rev, Problem: problem, RestartNeeded: s.stale(file, readable),
		Listen:        ConfigListen{Host: s.cfg.Host, Port: s.cfg.Port, HostFrom: "default", PortFrom: "default"},
		Canary:        file["canary"] != false,
		Orchestrators: []ConfigDesk{}, LaunchProfiles: []ConfigProfile{}, Timezone: localZoneName(), HomeDir: home}
	schedules := fileSchedules(file)
	if _, ok := file["host"].(string); ok {
		v.Listen.HostFrom = "config"
	}
	if _, ok := file["port"].(float64); ok {
		v.Listen.PortFrom = "config"
	}
	if os.Getenv("HERDR_YOICKS_HOST") != "" {
		v.Listen.HostFrom = "env"
	}
	if os.Getenv("HERDR_YOICKS_PORT") != "" {
		v.Listen.PortFrom = "env"
	}
	if disk.PublicURL != nil {
		v.PublicURL = *disk.PublicURL
	}
	if disk.NotifyURL != nil && *disk.NotifyURL != "" {
		v.NotifyURL = &ConfigURL{}
		if u, err := url.Parse(*disk.NotifyURL); err == nil && u.Host != "" {
			v.NotifyURL.Origin = u.Scheme + "://" + u.Host
		}
	}
	for _, d := range disk.Orchestrators {
		h := ConfigDesk{Name: d.Name, Label: d.Label, ClaudeConfigDir: abbrevHome(d.Env["CLAUDE_CONFIG_DIR"], home),
			CodexHome: abbrevHome(d.Env["CODEX_HOME"], home), OtherEnv: []string{}, Schedules: schedules[d.Name], Repos: d.Repos}
		if h.Schedules == nil {
			h.Schedules = []ConfigSchedule{}
		}
		if h.Repos == nil {
			h.Repos = []string{}
		}
		h.Templates = scheduleTemplates(d.Name, h.Schedules)
		for _, k := range slices.Sorted(maps.Keys(d.Env)) {
			if k != "CLAUDE_CONFIG_DIR" && k != "CODEX_HOME" {
				h.OtherEnv = append(h.OtherEnv, k)
			}
		}
		if _, msg := (&headlessRunner{def: d}).refusedEnv(); msg != "" {
			h.Problem = msg
		} else if dir := d.Env["CLAUDE_CONFIG_DIR"]; dir != "" {
			if info, err := os.Stat(dir); err != nil || !info.IsDir() {
				h.Problem = "its CLAUDE_CONFIG_DIR isn't a directory (yet)"
			}
		}
		v.Orchestrators = append(v.Orchestrators, h)
	}
	names := slices.Sorted(maps.Keys(disk.LaunchProfiles))
	// the built-in ones first, in their order
	slices.SortStableFunc(names, func(a, b string) int {
		ia, ib := slices.Index(defaultProfileOrder, a), slices.Index(defaultProfileOrder, b)
		switch {
		case ia >= 0 && ib >= 0:
			return ia - ib
		case ia >= 0:
			return -1
		case ib >= 0:
			return 1
		}
		return 0
	})
	set, _ := file["launch_profiles"].(map[string]any)
	for _, name := range names {
		_, builtin := defaultLaunchProfiles[name]
		_, inFile := set[name]
		v.LaunchProfiles = append(v.LaunchProfiles, ConfigProfile{Name: name, Argv: disk.LaunchProfiles[name].Argv, Builtin: builtin && !inFile})
	}
	return v
}

// restartRoute is POST /api/bridge/restart: the bridge ends as on a SIGTERM (its orchestrators
// stopped, to be resumed) and runs itself again, taking up config.json. Refused where the app
// couldn't follow it or it couldn't come back: a file that doesn't parse (the bridge would start
// on its defaults), a host or port that changed (the phone's way in goes through the old one), a
// binary that is gone.
func (s *server) restartRoute(w http.ResponseWriter) {
	file, _, problem, readable := diskConfig(s.cfg.File, s.cfg.DataDir)
	disk := configFrom(file)
	switch {
	case s.restart == nil:
		jsonError(w, http.StatusNotImplemented, "error", "this bridge can't restart itself")
	case !readable:
		jsonError(w, http.StatusConflict, "config_unreadable", problem)
	case disk.Host != s.cfg.Host || disk.Port != s.cfg.Port:
		jsonError(w, http.StatusConflict, "listen_changed", "config.json changes the host or port: restart the bridge at the PC")
	case !isExecutable(selfExe):
		jsonError(w, http.StatusConflict, "no_binary", "the bridge's binary isn't at "+selfExe+" any more: restart it at the PC")
	default:
		logf("[config] restart asked from the web UI")
		jsonOK(w, okWith(struct{}{}))
		s.restart()
	}
}

func isExecutable(path string) bool {
	info, err := os.Stat(path)
	return err == nil && info.Mode().IsRegular() && info.Mode().Perm()&0o111 != 0
}

// localZoneName is the PC's time zone: TZ's, else the zone /etc/localtime links to (Asia/Tokyo),
// else its abbreviation now (Go names time.Local "Local").
func localZoneName() string {
	if tz, set := os.LookupEnv("TZ"); set {
		return firstNonEmpty(strings.TrimPrefix(tz, ":"), "UTC") // Go's time.Local for an empty TZ
	}
	if p, err := filepath.EvalSymlinks("/etc/localtime"); err == nil {
		if _, name, ok := strings.Cut(p, "zoneinfo/"); ok {
			return name
		}
	}
	return time.Now().Format("MST")
}
