package scripts

// plugin-build.sh's two modes: by hand (a linked checkout) it builds from source and
// never downloads; with the manifest's `release` it installs only a release binary
// whose checksum matches release/checksums.txt.

import (
	"crypto/sha256"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

func TestPluginBuildModes(t *testing.T) {
	manifest, err := os.ReadFile("../herdr-plugin.toml")
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(manifest), `command = ["sh", "scripts/plugin-build.sh", "release"]`) {
		t.Error("the manifest's [[build]] must pass release: herdr runs it on install/update")
	}
	if _, err := exec.LookPath("curl"); err != nil {
		t.Skip("needs curl (file:// URLs)")
	}
	script, err := os.ReadFile("plugin-build.sh")
	if err != nil {
		t.Fatal(err)
	}
	name := fmt.Sprintf("yoicks_9.9.9_%s_%s", runtime.GOOS, runtime.GOARCH)
	release := []byte("release-binary")

	// setup is a plugin checkout at version 9.9.9 whose checksums.txt says sum, a
	// local release, and stubs for go (writes "source-binary" to -o) and pnpm
	setup := func(sum string) (root string, run func(args ...string) error) {
		root = t.TempDir()
		files := map[string]string{
			"scripts/plugin-build.sh": string(script),
			"herdr-plugin.toml":       "version = \"9.9.9\"\n",
			"release/checksums.txt":   sum + "  " + name + "\n",
			"rel/v9.9.9/" + name:      string(release),
			"stubs/pnpm":              "#!/bin/sh\necho pnpm \"$@\" >>\"$LOG\"\n",
			"stubs/go":                "#!/bin/sh\necho go \"$@\" >>\"$LOG\"\nprintf source-binary >\"$3\"\n",
		}
		for p, body := range files {
			full := filepath.Join(root, p)
			os.MkdirAll(filepath.Dir(full), 0o755)
			if err := os.WriteFile(full, []byte(body), 0o755); err != nil {
				t.Fatal(err)
			}
		}
		return root, func(args ...string) error {
			cmd := exec.Command("sh", append([]string{"scripts/plugin-build.sh"}, args...)...)
			cmd.Dir = root
			cmd.Env = append(os.Environ(), "PATH="+filepath.Join(root, "stubs")+":"+os.Getenv("PATH"),
				"LOG="+filepath.Join(root, "log"), "YOICKS_RELEASE_URL=file://"+filepath.Join(root, "rel"))
			out, err := cmd.CombinedOutput()
			if err != nil {
				return fmt.Errorf("%v: %s", err, out)
			}
			return nil
		}
	}
	read := func(p string) string { b, _ := os.ReadFile(p); return string(b) }
	good := fmt.Sprintf("%x", sha256.Sum256(release))

	root, run := setup(good)
	if err := run(); err != nil {
		t.Fatal("by hand:", err)
	}
	if got := read(filepath.Join(root, "bin", "yoicks")); got != "source-binary" {
		t.Errorf("by hand, bin/yoicks = %q, want the source build", got)
	}
	if err := run("release"); err != nil {
		t.Fatal("release:", err)
	}
	if got := read(filepath.Join(root, "bin", "yoicks")); got != string(release) {
		t.Errorf("release, bin/yoicks = %q, want the release binary", got)
	}
	if log := read(filepath.Join(root, "log")); strings.Count(log, "go build") != 1 {
		t.Errorf("go build ran %d times, want only by hand:\n%s", strings.Count(log, "go build"), log)
	}

	root, run = setup(strings.Repeat("0", 64)) // the release doesn't match its checksum
	if err := run("release"); err == nil {
		t.Error("release installed a binary whose checksum doesn't match")
	}
	if _, err := os.Stat(filepath.Join(root, "bin", "yoicks")); err == nil {
		t.Error("a mismatching binary was left in bin/")
	}
}

// Without pnpm, the source build runs the version package.json pins through npx, which
// comes with Node.js.
func TestPluginBuildWithoutPnpm(t *testing.T) {
	script, err := os.ReadFile("plugin-build.sh")
	if err != nil {
		t.Fatal(err)
	}
	root := t.TempDir()
	files := map[string]string{
		"scripts/plugin-build.sh": string(script),
		"package.json":            "{\n  \"engines\": {\"packageManager\": \"x\"},\n  \"packageManager\" :\n    \"pnpm@1.2.3\"\n}\n", // read as JSON: its spacing, a nested key of that name
		"stubs/npx":               "#!/bin/sh\necho npx \"$@\" >>\"$LOG\"\n",
		"stubs/go":                "#!/bin/sh\nprintf source-binary >\"$3\"\n",
	}
	for p, body := range files {
		full := filepath.Join(root, p)
		os.MkdirAll(filepath.Dir(full), 0o755)
		if err := os.WriteFile(full, []byte(body), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	// a PATH with no pnpm: the stubs and the few tools the script uses (node: npx comes with it, and reads package.json)
	for _, tool := range []string{"dirname", "sed", "mkdir", "node"} {
		p, err := exec.LookPath(tool)
		if tool == "node" && err == nil { // the binary itself, not a version manager's shim, which needs more on PATH
			var out []byte
			out, err = exec.Command(p, "-p", "process.execPath").Output()
			p = strings.TrimSpace(string(out))
		}
		if err != nil && tool == "node" {
			t.Skip("needs node (CI's Go jobs have none)")
		} else if err != nil {
			t.Fatal(err)
		}
		if err := os.Symlink(p, filepath.Join(root, "stubs", tool)); err != nil {
			t.Fatal(err)
		}
	}
	cmd := exec.Command("sh", "scripts/plugin-build.sh")
	cmd.Dir = root
	cmd.Env = append(os.Environ(), "PATH="+filepath.Join(root, "stubs"), "LOG="+filepath.Join(root, "log"))
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("%v: %s", err, out)
	}
	log, _ := os.ReadFile(filepath.Join(root, "log"))
	if want := "npx --yes pnpm@1.2.3 install --frozen-lockfile"; !strings.HasPrefix(string(log), want) {
		t.Errorf("log = %q, want it to start with %q", log, want)
	}

	// no packageManager it can read (none, or not a string): its error, never npx on registry packages named install
	// and run
	for _, pkg := range []string{"{\n  \"engines\": {}\n}\n", "{\n  \"packageManager\": [\"pnpm@1.2.3\"]\n}\n"} {
		os.Remove(filepath.Join(root, "log"))
		if err := os.WriteFile(filepath.Join(root, "package.json"), []byte(pkg), 0o644); err != nil {
			t.Fatal(err)
		}
		again := exec.Command("sh", "scripts/plugin-build.sh")
		again.Dir, again.Env = root, cmd.Env
		if out, err := again.CombinedOutput(); err == nil || !strings.Contains(string(out), "needs go and pnpm") {
			t.Errorf("%s: %v: %s", pkg, err, out)
		}
		if log, _ := os.ReadFile(filepath.Join(root, "log")); len(log) > 0 {
			t.Errorf("%s: npx ran: %q", pkg, log)
		}
	}
}
