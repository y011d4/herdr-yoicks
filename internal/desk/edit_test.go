package desk

import (
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"syscall"
	"testing"

	"github.com/y011d4/herdr-yoicks/internal/fsx"
	"github.com/y011d4/herdr-yoicks/internal/model"
	"github.com/y011d4/herdr-yoicks/internal/schedule"
)

func TestCheck(t *testing.T) {
	desk := func(env string) string {
		return `{"orchestrators": [{"name": "personal"}, {"name": "work", "claudeConfigDir": "~/.config/claude/work", "env": ` + env + `}]}`
	}
	profile := func(changes string) string { return `{"launchProfiles": ` + changes + `}` }
	repos := func(list string) string { return `{"orchestrators": [{"name": "a", "repos": ` + list + `}]}` }
	auto := func(n string) string { return `{"orchestrators": [{"name": "a", "autoCompact": ` + n + `}]}` }
	schedules := func(list string) string { return `{"schedules": {"desk": "personal", "list": ` + list + `}}` }
	var names []string
	for i := range 51 {
		names = append(names, fmt.Sprintf(`"V%d": null`, i))
	}
	many := "{" + strings.Join(names, ", ") + "}"
	for edit, want := range map[string]string{
		`{"orchestrators": []}`:                                                          "between 1 and",
		`{"orchestrators": [{"name": "a b"}]}`:                                           "orchestrators[0].name",
		`{"orchestrators": [{"name": "../up"}]}`:                                         "orchestrators[0].name",
		`{"orchestrators": [{"name": "a"}, {"name": "a"}]}`:                              "there twice",
		`{"orchestrators": [{"name": "a", "label": "two\nlines"}]}`:                      "label",
		`{"orchestrators": [{"name": "a", "label": "` + strings.Repeat("あ", 41) + `"}]}`: "label",
		`{"orchestrators": [{"name": "a", "claudeConfigDir": "relative/dir"}]}`:          "claudeConfigDir",
		`{"orchestrators": [{"name": "a", "codexHome": "~"}]}`:                           "codexHome",
		`{"publicUrl": "pc.example.ts.net"}`:                                             "publicUrl: an http(s) address",
		`{"publicUrl": "ftp://pc.example.ts.net"}`:                                       "publicUrl: an http(s) address",
		`{"publicUrl": "https://"}`:                                                      "publicUrl: an http(s) address",
		`{"publicUrl": "https://pc.example/a b"}`:                                        "publicUrl: an http(s) address",
		`{"publicUrl": "https://pc.example\nx"}`:                                         "publicUrl: an http(s) address",
		`{"publicUrl": "https://u:pw@pc.example"}`:                                       "no user or password",
		`{"publicUrl": "https://pc.example/?next=1"}`:                                    "no ? or #",
		`{"publicUrl": "https://pc.example/#frag"}`:                                      "no ? or #",
		`{"publicUrl": "https://pc.example/?"}`:                                          "no ? or #",
		desk(`{"ANTHROPIC_API_KEY": "sk"}`):                                              "orchestrators[1].env: ANTHROPIC_API_KEY: a headless orchestrator never runs with billing",
		desk(`{"CLAUDE_CODE_USE_BEDROCK": "1"}`):                                         "billing",
		desk(`{"HOME": "/elsewhere"}`):                                                   "HOME: a headless orchestrator runs in the bridge's home",
		desk(`{"XDG_CONFIG_HOME": "/elsewhere"}`):                                        "XDG_CONFIG_HOME",
		desk(`{"HERDR_SOCKET_PATH": "/x"}`):                                              "never reaches the orchestrator",
		desk(`{"TERM": "xterm"}`):                                                        "never reaches the orchestrator",
		desk(`{"CLAUDE_CONFIG_DIR": "/x"}`):                                              "CLAUDE_CONFIG_DIR has its own field",
		desk(`{"CODEX_HOME": null}`):                                                     "CODEX_HOME has its own field",
		desk(`{"1ST": "x"}`):                                                             "a variable's name",
		desk(`{"A B": "x"}`):                                                             "a variable's name",
		desk(`{"` + strings.Repeat("N", 65) + `": "x"}`):                                 "a variable's name",
		desk(`{"FOO": ""}`):                                                              "FOO: a value",
		desk(`{"FOO": "two\nlines"}`):                                                    "on one line",
		desk(`{"FOO": "` + strings.Repeat("v", 4097) + `"}`):                             "at most 4096",
		desk(many):                             "at most 50 changes",
		profile(`{"two\nlines": ["claude"]}`):  "launchProfiles: a profile's name: one line",
		profile(`{"constructor": ["claude"]}`): `constructor" is never read`,
		profile(`{"x": []}`):                   "x: a command",
		profile(`{"x": ["claude"` + strings.Repeat(`, "a"`, 64) + `]}`): "at most 64 arguments",
		profile(`{"x": [""]}`):                     "not empty",
		profile(`{"x": ["claude", ""]}`):           "not empty",
		profile(`{"x": ["claude", null]}`):         "not empty",
		profile(`{"x": ["my claude"]}`):            "the program, one word",
		profile(`{"x": ["claude", "two\nlines"]}`): "on one line",
		repos(`["src/app"]`):                       "orchestrators[0].repos",
		repos(`[""]`):                              "orchestrators[0].repos",
		repos(`["/a\nb"]`):                         "orchestrators[0].repos",
		auto(`1000`):                               "orchestrators[0].autoCompact: 0 (off), or at least 50000",
		auto(`-1`):                                 "orchestrators[0].autoCompact",
		repos(string(must(json.Marshal(slices.Repeat([]string{"/a"}, 31))))): "at most 30",
		`{"schedules": {"desk": "personal"}}`:                                "schedules.list",
		`{"schedules": {"desk": "a b", "list": []}}`:                         "schedules.desk",
		schedules(`null`):          "schedules.list",
		schedules(`[{"id": "x"}]`): "schedules.list[0].at",
		schedules(`[{"id": "x", "at": "09:00", "prompt": "x"}, {"id": "x", "at": "09:00", "prompt": "x"}]`):                "schedules.list[1].id: x is there twice",
		schedules(`[` + strings.TrimSuffix(strings.Repeat(`{"id": "x", "at": "09:00", "prompt": "x"}, `, 11), ", ") + `]`): "at most 10",
	} {
		var e ConfigEdit
		if err := json.Unmarshal([]byte(edit), &e); err != nil {
			t.Fatalf("%.60s: %v", edit, err)
		}
		if got := e.check(); !strings.Contains(got, want) {
			t.Errorf("%.90s: %q, want %q", edit, got, want)
		}
	}
	if got := (ConfigEdit{LaunchProfiles: map[string]*[]string{}}).check(); got != "" {
		t.Errorf("no change: %q", got)
	}
}

// fixture is a bridge's configuration for Save: its config.json, its Desks' data dir and its state dir, and the
// runners it has of Desks (whether each runs). A Desk is given as name|desk.json|env.json ("" = none).
type fixture struct {
	cfg  Config
	runs map[string]bool
}

func newFixture(t *testing.T, config string, desks ...string) *fixture {
	file, data := files(t, config)
	f := &fixture{cfg: Config{File: file, DataDir: data, StateDir: t.TempDir()}, runs: map[string]bool{}}
	for _, d := range desks { // name, desk.json, env.json
		parts := strings.SplitN(d, "|", 3)
		writeDesk(t, data, parts[0], parts[1], parts[2])
	}
	return f
}

func (f *fixture) rev() string { _, rev, _, _ := DiskConfig(f.cfg.File, f.cfg.DataDir); return rev }

// at saves edit (PATCH's JSON but baseRev) over baseRev: what it saved, or its refusal's code and message.
func (f *fixture) at(t *testing.T, baseRev, edit string) (what, code string) {
	t.Helper()
	var e ConfigEdit
	if err := json.Unmarshal([]byte(edit), &e); err != nil {
		t.Fatal(err)
	}
	what, _, err := Save(f.cfg, e, baseRev, func(name string) (bool, bool) { running, known := f.runs[name]; return known, running })
	var le *model.LifecycleError
	if errors.As(err, &le) {
		return le.Message, le.Code
	} else if err != nil {
		t.Fatal(err)
	}
	return what, ""
}

// save is at over the files' rev now, and fails the test on a refusal.
func (f *fixture) save(t *testing.T, edit string) string {
	t.Helper()
	what, code := f.at(t, f.rev(), edit)
	if code != "" {
		t.Fatalf("%s: %s %s", edit, code, what)
	}
	return what
}

func (f *fixture) file(name string) string {
	path := f.cfg.File
	if name != "" {
		path = filepath.Join(f.cfg.DataDir, "desks", name)
	}
	b, _ := os.ReadFile(path)
	return string(b)
}

func keysOf(text string) []string {
	var order []string
	obj, _ := fsx.ParseObject([]byte(text))
	for _, m := range obj {
		order = append(order, m.Key)
	}
	return order
}

// A save writes only what it changes, into the files as they are: config.json's other keys and their order, each Desk's
// other env; what it replaces is kept in a backup, private; a change made on disk meanwhile is a conflict; a file that
// is a symlink, or isn't a JSON object, is the user's to edit at the PC.
func TestSave(t *testing.T) {
	f := newFixture(t, `{"port": 8399, "notify_url": "https://ntfy.example.net/s3cret", "future_key": {"kept": [1, 2]},
  "launch_profiles": {"claude-sonnet": {"argv": ["claude", "--model", "sonnet"], "label": "kept too"}}, "desk_order": ["personal", "work"]}`,
		`personal|{"label": "Personal"}|`, `work|{"label": "Work"}|{"GH_TOKEN": "ghp_kept", "CLAUDE_CONFIG_DIR": "/home/u/.config/claude/work"}`)
	t.Setenv("HOME", "/home/u")
	before := f.file("")
	if what, code := f.at(t, "x", `{"canary": false}`); code != "conflict" || f.file("") != before {
		t.Fatalf("an old rev: %s %s", code, what)
	}
	if what, code := f.at(t, "x", `{"launchProfiles": {}}`); code != "invalid_params" || !strings.Contains(what, "nothing to change") {
		t.Errorf("nothing: %s %s", code, what)
	}
	if what, code := f.at(t, "x", `{"orchestrators": []}`); code != "invalid_params" {
		t.Errorf("a refused edit: %s %s", code, what)
	}
	if what := f.save(t, `{"canary": false}`); what != "canary" {
		t.Errorf("what: %q", what)
	}
	got := f.file("")
	if order := keysOf(got); !slices.Equal(order, []string{"port", "notify_url", "future_key", "launch_profiles", "desk_order", "canary"}) ||
		!strings.Contains(got, `"canary": false`) || !strings.Contains(got, `"label": "kept too"`) || !strings.Contains(got, `"kept"`) {
		t.Errorf("the file:\n%s", got)
	}
	backups, _ := os.ReadDir(filepath.Join(f.cfg.StateDir, "backups", "config.json"))
	backup := filepath.Join(f.cfg.StateDir, "backups", "config.json", backups[0].Name())
	if kept, _ := os.ReadFile(backup); len(backups) != 1 || string(kept) != before {
		t.Errorf("the backup: %v %s", backups, kept)
	}
	for _, p := range []string{f.cfg.File, backup} {
		if info, err := os.Stat(p); err != nil || info.Mode().Perm() != 0o600 {
			t.Errorf("%s: %v %v, want mode 0600", p, info, err)
		}
	}
	if f.save(t, `{"canary": true}`); strings.Contains(f.file(""), "canary") {
		t.Errorf("canary on is the key gone:\n%s", f.file(""))
	}

	// the Desks: reordered, relabelled, one added, an env path set, changed and cleared
	if what := f.save(t, `{"orchestrators": [
		{"name": "work", "label": "", "claudeConfigDir": "~/.config/claude/work", "codexHome": "~/.config/codex/work"},
		{"name": "side", "label": " Side ", "claudeConfigDir": "~/.config/claude/side", "codexHome": ""},
		{"name": "personal", "label": "Me", "claudeConfigDir": "", "codexHome": ""}]}`); what != "orchestrators" {
		t.Errorf("what: %q", what)
	}
	for _, c := range []struct{ name, file, want string }{
		{"work", "desk.json", "{}\n"}, // the label gone
		{"side", "desk.json", "{\n  \"label\": \"Side\"\n}\n"},
		{"personal", "desk.json", "{\n  \"label\": \"Me\"\n}\n"},
		{"personal", "env.json", ""}, // none, as before
		// in the order it had: GH_TOKEN before the path that was there (the same directory, written another way: left as
		// it was written), the new one last
		{"work", "env.json", "{\n  \"GH_TOKEN\": \"ghp_kept\",\n  \"CLAUDE_CONFIG_DIR\": \"/home/u/.config/claude/work\",\n  \"CODEX_HOME\": \"~/.config/codex/work\"\n}\n"},
		{"side", "env.json", "{\n  \"CLAUDE_CONFIG_DIR\": \"~/.config/claude/side\"\n}\n"},
	} {
		if got := f.file(filepath.Join(c.name, c.file)); got != c.want {
			t.Errorf("%s's %s:\n%s", c.name, c.file, got)
		}
	}
	for _, name := range []string{"env.json", "desk.json"} { // what it replaced, in its Desk's backups/, private as the files are
		kept, _ := filepath.Glob(filepath.Join(f.cfg.DataDir, "desks", "work", "backups", name, "*"))
		if len(kept) == 0 {
			t.Errorf("no backup of work's %s", name)
		}
		for _, k := range kept {
			if info, _ := os.Stat(k); info.Mode().Perm() != 0o600 {
				t.Errorf("%s: %v", k, info.Mode())
			}
		}
	}
	side := filepath.Join(f.cfg.DataDir, "desks", "side")
	for p, want := range map[string]os.FileMode{side: 0o700, filepath.Join(side, "env.json"): 0o600, filepath.Join(side, "desk.json"): 0o600} {
		if info, err := os.Stat(p); err != nil || info.Mode().Perm() != want {
			t.Errorf("%s: %v %v", p, info, err)
		}
	}
	if !strings.Contains(f.file(""), "\"desk_order\": [\n    \"work\",\n    \"side\",\n    \"personal\"\n  ]") || strings.Contains(f.file(""), "ghp_kept") {
		t.Errorf("config.json:\n%s", f.file(""))
	}
	read, _, _, _ := DiskConfig(f.cfg.File, f.cfg.DataDir)
	var names []string
	for _, o := range ConfigFrom(read).Orchestrators {
		names = append(names, o.Name+"="+o.Label+"="+o.Env["CLAUDE_CONFIG_DIR"])
	}
	if !slices.Equal(names, []string{"work=work=/home/u/.config/claude/work", "side=Side=/home/u/.config/claude/side", "personal=Me="}) {
		t.Errorf("as read back: %v", names)
	}

	// what the app can't save over: refused before anything is written
	saved := f.file("")
	for name, set := range map[string]func(){
		"a symlink": func() {
			target := filepath.Join(t.TempDir(), "dotfiles.json")
			os.WriteFile(target, []byte(saved), 0o600)
			os.Remove(f.cfg.File)
			os.Symlink(target, f.cfg.File)
		},
		"not JSON":          func() { os.WriteFile(f.cfg.File, []byte(`{"port": 8399,`), 0o600) },
		"a broken env.json": func() { os.WriteFile(filepath.Join(side, "env.json"), []byte(`{`), 0o600) },
	} {
		set()
		if what, code := f.at(t, f.rev(), `{"canary": false}`); code != "not_editable" {
			t.Errorf("%s: %s %s", name, code, what)
		}
		os.Remove(f.cfg.File)
		os.WriteFile(f.cfg.File, []byte(saved), 0o600)
		os.WriteFile(filepath.Join(side, "env.json"), []byte("{}\n"), 0o600)
	}
}

// The connect QR's address as the bridge reads it, and a Desk's other env variables: set where they stand, taken out
// (one a start refuses too), new ones after them, in env.json; what the save says names them, never a value; a Desk's
// last variable out leaves {} (a save never deletes a file).
func TestSaveEnv(t *testing.T) {
	f := newFixture(t, `{"public_url": "https://old.example.ts.net"}`, `personal|{}|`,
		`work|{}|{"GH_TOKEN": "ghp_old", "CLAUDE_CONFIG_DIR": "~/.config/claude/work", "ANTHROPIC_API_KEY": "sk-refused", "EDITOR": "vi"}`)
	if what := f.save(t, `{"publicUrl": " https://pc.example.ts.net:8443/yoicks/ "}`); what != "public_url" ||
		!strings.Contains(f.file(""), `"public_url": "https://pc.example.ts.net:8443/yoicks"`) {
		t.Errorf("the public URL: %q\n%s", what, f.file(""))
	}
	if f.save(t, `{"publicUrl": ""}`); strings.Contains(f.file(""), "public_url") {
		t.Errorf("no public URL:\n%s", f.file(""))
	}
	what := f.save(t, `{"orchestrators": [{"name": "personal"},
		{"name": "work", "claudeConfigDir": "~/.config/claude/work", "env": {"GH_TOKEN": "ghp_new", "EDITOR": null, "NEW_ONE": "n3w", "ANTHROPIC_API_KEY": null, "NOT_THERE": null}}]}`)
	if what != "orchestrators (work's env: ANTHROPIC_API_KEY taken out, EDITOR taken out, GH_TOKEN set, NEW_ONE set, NOT_THERE taken out)" {
		t.Errorf("what: %q", what)
	}
	if got := f.file("work/env.json"); got != "{\n  \"GH_TOKEN\": \"ghp_new\",\n  \"CLAUDE_CONFIG_DIR\": \"~/.config/claude/work\",\n  \"NEW_ONE\": \"n3w\"\n}\n" ||
		strings.Contains(f.file("")+f.file("work/desk.json"), `"env"`) {
		t.Errorf("work's env:\n%s", got)
	}
	read, _, _, _ := DiskConfig(f.cfg.File, f.cfg.DataDir)
	if work := View(Config{}, read, "", "", nil).Orchestrators[1]; !slices.Equal(work.OtherEnv, []string{"GH_TOKEN", "NEW_ONE"}) || strings.Contains(work.Problem, "its env sets") {
		t.Errorf("as read back: %+v", work)
	}
	// what changes what the orchestrator runs or where its traffic goes is no more than the token already reaches
	os.WriteFile(filepath.Join(f.cfg.DataDir, "desks", "personal", "env.json"), []byte(`{"KEPT": "1"}`), 0o600)
	os.Remove(filepath.Join(f.cfg.DataDir, "desks", "work", "env.json"))
	f.save(t, `{"orchestrators": [{"name": "personal", "env": {"LD_PRELOAD": "/x.so", "PATH": "/opt/bin:/usr/bin"}}, {"name": "work"}]}`)
	if got := f.file("personal/env.json"); !strings.Contains(got, `"LD_PRELOAD": "/x.so"`) || !strings.Contains(got, `"PATH": "/opt/bin:/usr/bin"`) {
		t.Errorf("set:\n%s", got)
	}
	f.save(t, `{"orchestrators": [{"name": "personal", "env": {"LD_PRELOAD": null, "PATH": null, "KEPT": null}}, {"name": "work", "env": {"ONLY": "1"}}]}`)
	f.save(t, `{"orchestrators": [{"name": "personal"}, {"name": "work", "env": {"ONLY": null}}]}`)
	if f.file("personal/env.json") != "{}\n" || f.file("work/env.json") != "{}\n" {
		t.Errorf("the last ones out:\n%s\n%s", f.file("personal/env.json"), f.file("work/env.json"))
	}
}

// The launch profiles: an argv set or replaced where it stands (the entry's other keys kept), a new one after them, one
// taken out (a built-in one is its own again), whatever program it names; what the save says names them; the last ones
// out leave no launch_profiles.
func TestSaveProfiles(t *testing.T) {
	f := newFixture(t, `{"launch_profiles": {"claude-sonnet": {"argv": ["claude", "--model", "sonnet"], "label": "kept"}, "codex": {"argv": ["codex", "--full-auto"]}}}`,
		`personal|{}|`)
	what := f.save(t, `{"launchProfiles": {"claude-sonnet": ["claude", "--model", "sonnet[1m]"], "codex": null,
		"my-tool": ["gemini", "--yolo"], "not.there": null, "tab\tname": null, "claude": ["claude"], "a long name with spaces, as a file may have": ["claude"]}}`)
	if what != `launch_profiles (launch profiles: a long name with spaces, as a file may have set, claude set, claude-sonnet set, codex taken out, my-tool set, not.there taken out, "tab\tname" taken out)` {
		t.Errorf("what: %s", what)
	}
	top, _ := fsx.ParseObject([]byte(f.file("")))
	raw, _ := top.Get("launch_profiles")
	sonnet, _ := must(fsx.ParseObject(raw)).Get("claude-sonnet")
	if names := keysOf(string(raw)); !slices.Equal(names, []string{"claude-sonnet", "a long name with spaces, as a file may have", "claude", "my-tool"}) ||
		string(must(json.Marshal(json.RawMessage(sonnet)))) != `{"argv":["claude","--model","sonnet[1m]"],"label":"kept"}` {
		t.Errorf("the file: %v\n%s", names, f.file(""))
	}
	read, _, _, _ := DiskConfig(f.cfg.File, f.cfg.DataDir)
	if p := ConfigFrom(read).LaunchProfiles; !slices.Equal(p["codex"].Argv, []string{"codex"}) || !slices.Equal(p["my-tool"].Argv, []string{"gemini", "--yolo"}) {
		t.Errorf("as read back: %v", p)
	}
	for _, p := range View(Config{}, read, "", "", nil).LaunchProfiles { // built in: one the file doesn't set
		if want := p.Name == "codex" || p.Name == "opencode"; p.Builtin != want {
			t.Errorf("%s builtin %v", p.Name, p.Builtin)
		}
	}
	if f.save(t, `{"launchProfiles": {"claude-sonnet": null, "my-tool": null, "claude": null, "a long name with spaces, as a file may have": null}}`); strings.Contains(f.file(""), "launch_profiles") {
		t.Errorf("the last ones out:\n%s", f.file(""))
	}
}

// A Desk's repositories: set as typed (one the file names already as the file writes it), kept by an edit that leaves
// them out, taken out with [].
func TestSaveRepos(t *testing.T) {
	f := newFixture(t, "", `personal|{"repos": ["~/src/app"]}|`, `work|{}|`)
	home := os.Getenv("HOME")
	f.save(t, `{"orchestrators": [{"name": "personal", "repos": ["`+home+`/src/app", "/srv/site/", "~/src/app"]}, {"name": "work"}]}`)
	if got := f.file("personal/desk.json"); !strings.Contains(got, "\"repos\": [\n    \"~/src/app\",\n    \"/srv/site/\",") {
		t.Errorf("the file:\n%s", got)
	}
	f.save(t, `{"orchestrators": [{"name": "personal", "label": "Me"}, {"name": "work", "repos": ["/srv/w"]}]}`)
	if !strings.Contains(f.file("personal/desk.json"), "/srv/site/") || !strings.Contains(f.file("work/desk.json"), "/srv/w") {
		t.Errorf("left out:\n%s", f.file("personal/desk.json"))
	}
	if f.save(t, `{"orchestrators": [{"name": "personal", "label": "Me", "repos": []}, {"name": "work"}]}`); strings.Contains(f.file("personal/desk.json"), "repos") {
		t.Errorf("[] left the key:\n%s", f.file("personal/desk.json"))
	}
}

// A Desk's color: one of DeskColors, set as given, kept by an edit that leaves it out, taken out with ""; any other
// refused before anything is written.
func TestSaveColor(t *testing.T) {
	f := newFixture(t, "", `personal|{"label": "Me"}|`, `work|{"color": "red"}|`)
	f.save(t, `{"orchestrators": [{"name": "personal", "label": "Me", "color": "cyan"}, {"name": "work"}]}`)
	if !strings.Contains(f.file("personal/desk.json"), `"color": "cyan"`) || !strings.Contains(f.file("work/desk.json"), `"color": "red"`) {
		t.Errorf("set, left out:\n%s\n%s", f.file("personal/desk.json"), f.file("work/desk.json"))
	}
	if f.save(t, `{"orchestrators": [{"name": "personal", "label": "Me", "color": ""}, {"name": "work", "color": "red"}]}`); strings.Contains(f.file("personal/desk.json"), "color") {
		t.Errorf("none left the key:\n%s", f.file("personal/desk.json"))
	}
	before := f.file("work/desk.json")
	if what, code := f.at(t, f.rev(), `{"orchestrators": [{"name": "personal"}, {"name": "work", "color": "#ff0000"}]}`); code != "invalid_params" || !strings.Contains(what, "orchestrators[1].color: one of red, orange,") {
		t.Errorf("a color not in the palette: %s %s", code, what)
	}
	if f.file("work/desk.json") != before {
		t.Errorf("written all the same:\n%s", f.file("work/desk.json"))
	}
}

// What the user wrote by hand on how a Desk runs (billing, command, tools) stays through a save from the app, and the app
// still sets no billing variable, in a Desk with billing "any" too.
func TestSaveKeepsHowADeskRuns(t *testing.T) {
	f := newFixture(t, "", `side|{"billing": "any", "command": ["/opt/wrap.sh", "-q"], "tools": ["mcp__shell__run"], "label": "Side"}|{"ANTHROPIC_API_KEY": "sk"}`)
	f.save(t, `{"orchestrators": [{"name": "side", "label": "Other", "color": "cyan", "autoCompact": 0}]}`)
	d := parseOrchestrators(WithDesks(nil)["orchestrators"], "/home/u", "/d")[0]
	if d.Label != "Other" || !d.AnyBilling || !slices.Equal(d.Command, []string{"/opt/wrap.sh", "-q"}) || !slices.Equal(d.Tools, []string{"mcp__shell__run"}) || d.Env["ANTHROPIC_API_KEY"] != "sk" {
		t.Errorf("after a save: %+v\n%s", d, f.file("side/desk.json"))
	}
	if why := (ConfigEdit{Orchestrators: &[]DeskEdit{{Name: "side", Env: map[string]*string{"ANTHROPIC_API_KEY": new("sk-2")}}}}).check(); !strings.Contains(why, "never runs with billing") {
		t.Errorf("a key from the app: %q", why)
	}
}

// A Desk's auto_compact: set as given, the default as the key's absence, one the bridge reads as it is kept as written
// (no change), and kept by an edit that leaves it out.
func TestSaveAutoCompact(t *testing.T) {
	f := newFixture(t, "", `personal|{"auto_compact": 150000}|`, `work|{}|`)
	f.save(t, `{"orchestrators": [{"name": "personal", "autoCompact": 150000}, {"name": "work", "autoCompact": 0}]}`)
	if !strings.Contains(f.file("personal/desk.json"), `"auto_compact": 150000`) || !strings.Contains(f.file("work/desk.json"), `"auto_compact": 0`) {
		t.Errorf("the files:\n%s\n%s", f.file("personal/desk.json"), f.file("work/desk.json"))
	}
	f.save(t, `{"orchestrators": [{"name": "personal", "autoCompact": 80000}, {"name": "work"}]}`)
	if !strings.Contains(f.file("personal/desk.json"), `"auto_compact": 80000`) || !strings.Contains(f.file("work/desk.json"), `"auto_compact": 0`) {
		t.Errorf("set, left out:\n%s\n%s", f.file("personal/desk.json"), f.file("work/desk.json"))
	}
	f.save(t, `{"orchestrators": [{"name": "personal", "autoCompact": 150000}, {"name": "work"}]}`)
	if strings.Contains(f.file("personal/desk.json"), "auto_compact") {
		t.Errorf("the default left the key:\n%s", f.file("personal/desk.json"))
	}
}

// A Desk's schedules, all of them, by id: what the app doesn't know of one stays where it is, the command trimmed as the
// bridge reads it; a Desk not in the file has none, but the bridge's default Desk, which gets an entry; none takes the
// key out.
func TestSaveSchedules(t *testing.T) {
	f := newFixture(t, "", `personal|{"schedules": [{"id": "digest", "at": "18:00", "prompt": "Sum up.", "note": "kept"}, {"id": "old", "at": "09:00", "prompt": "x"}]}|`)
	if what, code := f.at(t, f.rev(), `{"schedules": {"desk": "nope", "list": []}}`); code != "not_found" || !strings.Contains(what, "isn't a Desk") {
		t.Errorf("no such Desk: %s %s", code, what)
	}
	what := f.save(t, `{"schedules": {"desk": "personal", "list": [
	  {"id": "digest", "label": "", "enabled": false, "at": "18:30", "every": 0, "days": ["mon"], "between": null, "tz": "", "command": "", "wakeOn": "", "prompt": "Sum up."},
	  {"id": "reviews", "label": "Reviews", "enabled": true, "at": "", "every": 5, "days": [], "between": ["09:00", "19:00"], "tz": "UTC",
	   "command": "  gh search prs  ", "wakeOn": "new_lines", "prompt": "Review."}]}}`)
	if what != "schedules (personal's schedules: digest, reviews (its command set); removed old)" {
		t.Errorf("what: %q", what)
	}
	want := `{
  "schedules": [
    {
      "id": "digest",
      "at": "18:30",
      "prompt": "Sum up.",
      "note": "kept",
      "enabled": false,
      "days": [
        "mon"
      ]
    },
    {
      "id": "reviews",
      "label": "Reviews",
      "every": 5,
      "between": [
        "09:00",
        "19:00"
      ],
      "tz": "UTC",
      "command": "gh search prs",
      "wake_on": "new_lines",
      "prompt": "Review."
    }
  ]
}
`
	if got := f.file("personal/desk.json"); got != want {
		t.Errorf("got\n%s", got)
	}
	if f.save(t, `{"schedules": {"desk": "personal", "list": []}}`); strings.Contains(f.file("personal/desk.json"), "schedules") {
		t.Errorf("%s", f.file("personal/desk.json"))
	}
	d := newFixture(t, "", "default|{}\n|")
	os.RemoveAll(filepath.Join(d.cfg.DataDir, "desks", "default"))
	d.save(t, `{"schedules": {"desk": "default", "list": [{"id": "digest", "enabled": true, "at": "18:00", "prompt": "Sum up."}]}}`)
	if got := d.file("default/desk.json"); !strings.Contains(got, `"id": "digest"`) {
		t.Errorf("the default Desk: %s", got)
	}
}

// A save that changes nothing writes nothing (desk_order included, where config.json has none) and answers the files'
// rev; the first file is made with its dir; one made meanwhile is a conflict.
func TestSaveNothingAndTheFirstFile(t *testing.T) {
	f := newFixture(t, "", "default|{}\n|")
	f.cfg.File = filepath.Join(t.TempDir(), "made", "config.json")
	rev := f.rev()
	var e ConfigEdit
	json.Unmarshal([]byte(`{"orchestrators": [{"name": "default"}]}`), &e)
	if what, again, err := Save(f.cfg, e, rev, func(string) (bool, bool) { return false, false }); what != "" || again != rev || err != nil {
		t.Errorf("a save of nothing: %q %q %v", what, again, err)
	}
	if _, err := os.Lstat(f.cfg.File); !errors.Is(err, fs.ErrNotExist) {
		t.Errorf("config.json made by a save of nothing: %v", err)
	}
	label := strings.Repeat("あ", 40) // counted in characters (120 bytes)
	f.save(t, `{"orchestrators": [{"name": "default", "label": "`+label+`"}, {"name": "work", "claudeConfigDir": "~/.config/claude/work", "codexHome": "~/.config/codex/work"}]}`)
	if got := f.file(""); got != "{\n  \"desk_order\": [\n    \"default\",\n    \"work\"\n  ]\n}\n" {
		t.Errorf("the new file:\n%s", got)
	}
	if got := f.file("work/env.json"); got != "{\n  \"CLAUDE_CONFIG_DIR\": \"~/.config/claude/work\",\n  \"CODEX_HOME\": \"~/.config/codex/work\"\n}\n" {
		t.Errorf("the new env.json:\n%s", got)
	}
	if what, code := f.at(t, rev, `{"canary": false}`); code != "conflict" {
		t.Errorf("a file made meanwhile: %s %s", code, what)
	}
	f.cfg.DataDir = ""
	if what, code := f.at(t, f.rev(), `{"orchestrators": [{"name": "other"}]}`); code != "error" || !strings.Contains(what, "no data dir") {
		t.Errorf("no data dir: %s %s", code, what)
	}
}

// A file written by hand (one line, its own spacing) is rewritten only for a change of its content: a save of nothing
// leaves every file as it is, and one of another key leaves the Desks' files, with no backup.
func TestSaveKeepsFilesAsWritten(t *testing.T) {
	f := newFixture(t, `{"port": 8399}`, `personal|{"label": "P"}|{"EDITOR": "vi"}`)
	if what := f.save(t, `{"orchestrators": [{"name": "personal", "label": "P"}]}`); what != "" || f.file("") != `{"port": 8399}` {
		t.Errorf("a save of nothing: %q\n%s", what, f.file(""))
	}
	f.save(t, `{"canary": false}`)
	backups, _ := os.ReadDir(filepath.Join(f.cfg.DataDir, "desks", "personal", "backups"))
	if got := f.file("personal/desk.json") + f.file("personal/env.json"); got != `{"label": "P"}{"EDITOR": "vi"}` || len(backups) != 0 {
		t.Errorf("a save of canary rewrote a Desk's files: %s %v", got, backups)
	}
}

// A new Desk whose files can't be written leaves no dir behind, which would be no Desk's: the same save goes through
// once they can.
func TestSaveNewDeskThatFails(t *testing.T) {
	if os.Geteuid() == 0 {
		t.Skip("root writes into a dir of mode 0")
	}
	f := newFixture(t, "", "personal|{}\n|")
	edit := `{"orchestrators": [{"name": "personal"}, {"name": "side"}]}`
	var what, code string
	func() {
		defer syscall.Umask(syscall.Umask(0o777)) // its dir is made with mode 0: nothing can be written in it
		what, code = f.at(t, f.rev(), edit)
	}()
	if left, _ := os.ReadDir(filepath.Join(f.cfg.DataDir, "desks")); code != "error" || len(left) != 1 {
		t.Fatalf("a write that fails: %s %s, left %v", code, what, left)
	}
	if f.save(t, edit); f.file("side/desk.json") != "{}\n" {
		t.Errorf("side's desk.json: %q", f.file("side/desk.json"))
	}
}

// A Desk taken out goes to removed/, logged at once; one that runs isn't, before or after the look (it started
// meanwhile); one taken out since the bridge's start is added again only after a restart; a new name whose dir is there
// and is no Desk's is the user's; a Desk that can't be moved out stops the save before anything is written.
func TestSaveTakesOut(t *testing.T) {
	log := logged(t)
	f := newFixture(t, "", "h1|{}\n|", "h2|{}\n|")
	f.cfg.Orchestrators = []OrchestratorDef{{Name: "h1"}, {Name: "h2"}}
	f.runs = map[string]bool{"h1": true, "h2": false}
	if what, code := f.at(t, f.rev(), `{"orchestrators": [{"name": "h2"}]}`); code != "running" || !strings.Contains(what, "h1 is running") {
		t.Errorf("a running Desk: %s %s", code, what)
	}
	f.save(t, `{"orchestrators": [{"name": "h1"}, {"name": "h2", "label": "H2"}]}`) // another Desk's save goes through while it runs
	f.cfg.Orchestrators = nil                                                       // started since the look: the second look refuses it too
	if what, code := f.at(t, f.rev(), `{"orchestrators": [{"name": "h2"}]}`); code != "running" {
		t.Errorf("one started meanwhile: %s %s", code, what)
	}
	f.runs["h1"] = false
	if what := f.save(t, `{"orchestrators": [{"name": "h2", "label": "H2"}]}`); !strings.HasPrefix(what, "orchestrators (h1's files moved to ") {
		t.Errorf("what: %q", what)
	}
	removed, _ := filepath.Glob(filepath.Join(f.cfg.DataDir, "removed", "h1-*"))
	if _, err := os.Stat(filepath.Join(f.cfg.DataDir, "desks", "h1")); len(removed) != 1 || !errors.Is(err, fs.ErrNotExist) || !strings.Contains(log.String(), "[config] h1 taken out from the web UI: its files moved to ") {
		t.Fatalf("removed %v, %v; log %s", removed, err, log)
	}
	if what, code := f.at(t, f.rev(), `{"orchestrators": [{"name": "h2"}, {"name": "h1"}]}`); code != "restart_first" {
		t.Errorf("added again: %s %s", code, what)
	}
	f.save(t, `{"orchestrators": [{"name": "h2"}, {"name": "h3"}]}`)
	if again, _ := filepath.Glob(filepath.Join(f.cfg.DataDir, "removed", "*")); len(again) != 1 {
		t.Errorf("a save after a take-out moved %v", again)
	}
	os.MkdirAll(filepath.Join(f.cfg.DataDir, "desks", "odd"), 0o700) // refused before h3 would move
	if what, code := f.at(t, f.rev(), `{"orchestrators": [{"name": "h2"}, {"name": "odd"}]}`); code != "exists" || f.file("h3/desk.json") == "" {
		t.Errorf("a dir that is no Desk's: %s %s", code, what)
	}
	// removed/ can't be made (a file in its place)
	os.Rename(filepath.Join(f.cfg.DataDir, "removed"), filepath.Join(f.cfg.DataDir, "removed.was"))
	os.WriteFile(filepath.Join(f.cfg.DataDir, "removed"), nil, 0o600)
	written, h2 := f.file(""), f.file("h2/desk.json")
	if what, code := f.at(t, f.rev(), `{"orchestrators": [{"name": "h2", "label": "Changed"}]}`); code != "error" || !strings.Contains(what, "could not move") ||
		f.file("") != written || f.file("h2/desk.json") != h2 || f.file("h3/desk.json") == "" {
		t.Errorf("a take-out that can't move its dir: %s %s", code, what)
	}
}

// A file changed on disk as the save writes it: a conflict, and a file that turned into a link, not editable.
func TestSaveError(t *testing.T) {
	for err, code := range map[error]string{fsx.ErrChanged: "conflict", fsx.ErrNotRegular: "not_editable", errors.New("disk full"): "error"} {
		var le *model.LifecycleError
		if !errors.As(saveError("config.json", err), &le) || le.Code != code {
			t.Errorf("%v: %v", err, le)
		}
	}
}

// A command a Desk sets or changes is saved waiting for the user's approval (desk.json's `pending`): the app's saves
// keep it waiting, but for the user's approval of that very command, or a command of their own; a Desk's later change
// makes it wait again. Nothing a request decodes makes a save a Desk's.
func TestSaveSchedulesApproval(t *testing.T) {
	f := newFixture(t, "", `personal|{"schedules": [{"id": "prs", "every": 60, "command": "gh pr list", "prompt": "Tell me."}]}|`)
	desk := func(command string) string {
		t.Helper()
		e := ConfigEdit{Schedules: &SchedulesEdit{Desk: "personal", ByDesk: true, List: []schedule.Fields{
			{ID: "prs", Enabled: true, Every: 60, Days: []string{}, Command: command, Prompt: "Tell me."}}}}
		what, _, err := Save(f.cfg, e, f.rev(), func(string) (bool, bool) { return true, true })
		if err != nil {
			t.Fatal(err)
		}
		return what
	}
	user := func(command string, approve ...string) (string, string) { // approve: the hash approved for prs
		t.Helper()
		var a map[string]string
		if len(approve) > 0 {
			a = map[string]string{"prs": approve[0]}
		}
		b, _ := json.Marshal(map[string]any{"schedules": map[string]any{"desk": "personal", "approve": a, "list": []schedule.Fields{
			{ID: "prs", Enabled: true, Every: 60, Days: []string{}, Command: command, Prompt: "Tell me."}}}})
		return f.at(t, f.rev(), string(b))
	}
	kept := func() bool { // desk.json's approved_before: the command was the user's before the Desk changed it
		t.Helper()
		var d struct {
			Schedules []struct {
				Kept bool `json:"approved_before"`
			} `json:"schedules"`
		}
		json.Unmarshal([]byte(f.file("personal/desk.json")), &d)
		return d.Schedules[0].Kept
	}
	mark := func() string {
		t.Helper()
		var d struct {
			Schedules []struct {
				Pending string `json:"pending"`
			} `json:"schedules"`
		}
		json.Unmarshal([]byte(f.file("personal/desk.json")), &d)
		return d.Schedules[0].Pending
	}
	h := schedule.CommandHash
	if desk("gh pr list"); mark() != "" { // left as the user approved it
		t.Fatalf("%s", f.file("personal/desk.json"))
	}
	if what := desk("gh pr list --draft"); what != "schedules (personal's schedules: prs (its command set, waiting for the user's approval))" || mark() != h("gh pr list --draft") || !kept() {
		t.Fatalf("%q %s", what, f.file("personal/desk.json"))
	}
	if user("gh pr list --draft"); mark() != h("gh pr list --draft") || !kept() { // the form saved as it was (another one's switch, say)
		t.Errorf("approved unasked: %s", f.file("personal/desk.json"))
	}
	if what, code := user("gh pr list --draft", h("gh pr list")); code != "not_found" || !strings.Contains(what, "nothing waits for approval") || mark() == "" {
		t.Errorf("another text approved: %s %s %s", code, what, f.file("personal/desk.json"))
	}
	var e ConfigEdit // a request can't make its save a Desk's
	json.Unmarshal([]byte(`{"schedules": {"desk": "personal", "list": [], "ByDesk": true, "byDesk": true}}`), &e)
	if e.Schedules.ByDesk {
		t.Error("ByDesk decoded")
	}
	if what, code := user("gh pr list --draft", h("gh pr list --draft")); code != "" || what != "schedules (personal's schedules: prs (its command approved))" || mark() != "" || kept() {
		t.Errorf("%s %s %s", code, what, f.file("personal/desk.json"))
	}
	if desk("gh pr list --state all"); mark() != h("gh pr list --state all") || !kept() { // approved: the user's again
		t.Errorf("changed again, yet approved: %s", f.file("personal/desk.json"))
	}
	if what, code := user("gh pr list --state open"); code != "" || mark() != "" || kept() || !strings.Contains(what, "prs (its command set)") { // the user's own command
		t.Errorf("%s %s %s", code, what, f.file("personal/desk.json"))
	}
	if what, code := user("gh pr list --state open", strings.Repeat("g", 64)); code != "invalid_params" {
		t.Errorf("a bad approval: %s %s", code, what)
	}
}

// An approval names its schedule as well as its command: the same command waiting in another schedule (a Desk's copy of
// one approved, say) waits on.
func TestSaveSchedulesApprovalBound(t *testing.T) {
	f := newFixture(t, "", `personal|{"schedules": [{"id": "a", "every": 60, "command": "date", "pending": "x", "prompt": "p"},
		{"id": "b", "every": 60, "command": "date", "pending": "x", "prompt": "p"}]}|`)
	h := schedule.CommandHash("date")
	save := func(approve map[string]string) (string, string) {
		t.Helper()
		b, _ := json.Marshal(map[string]any{"schedules": map[string]any{"desk": "personal", "approve": approve, "list": []schedule.Fields{
			{ID: "a", Enabled: true, Every: 60, Days: []string{}, Command: "date", Prompt: "p"},
			{ID: "b", Enabled: true, Every: 60, Days: []string{}, Command: "date", Prompt: "p"}}}})
		return f.at(t, f.rev(), string(b))
	}
	marks := func() string {
		t.Helper()
		var d struct {
			Schedules []struct {
				Pending *string `json:"pending"`
			} `json:"schedules"`
		}
		json.Unmarshal([]byte(f.file("personal/desk.json")), &d)
		return fmt.Sprintf("%t %t", d.Schedules[0].Pending != nil, d.Schedules[1].Pending != nil)
	}
	for _, bad := range []map[string]string{{"c": h}, {"b": schedule.CommandHash("ls")}} {
		if what, code := save(bad); code != "not_found" || marks() != "true true" {
			t.Errorf("%v: %s %s %s", bad, code, what, marks())
		}
	}
	if what, code := save(map[string]string{"a": h}); code != "" || what != "schedules (personal's schedules: a (its command approved), b)" || marks() != "false true" {
		t.Errorf("%s %s %s", code, what, marks())
	}
}
