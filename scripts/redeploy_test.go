package scripts

// redeploy.sh against a throwaway origin and its linked clone: a fake herdr (actions, their
// logs, the linked path, and /healthz and /api/state as files, or a test server for the
// Desks' wait) and a stub plugin-build.sh that writes bin/yoicks as "built <commit>", or fails in
// a commit with a BROKEN file.

import (
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
)

const fakeHerdr = `#!/bin/sh
echo "$*" >>"$FAKE/calls"
case "$1 $2" in
"plugin list") printf '{"result":{"plugins":[{"plugin_id":"t.yoicks","plugin_root":"%s","source":{"kind":"local"}}]}}' "$ROOT" ;;
"plugin log") printf '{"result":{"logs":[{"log_id":"l%s","status":"succeeded"}]}}' "$(cat "$FAKE/n")" ;;
"plugin action")
	echo $(($(cat "$FAKE/n" 2>/dev/null || echo 0) + 1)) >"$FAKE/n"
	case $4 in
	*.stop) rm -f "$FAKE/healthz"; if [ -n "${ON_STOP:-}" ]; then sh -c "$ON_STOP"; fi ;;
	*.start)
		echo "start $(cat "$ROOT/bin/yoicks")" >>"$FAKE/calls"
		if [ -e "$FAKE/unhealthy" ]; then rm "$FAKE/unhealthy"; else echo '{"ok":true,"herdrConnected":true}' >"$FAKE/healthz"; fi ;;
	esac
	printf '{"result":{"log":{"log_id":"l%s","status":"running"}}}' "$(cat "$FAKE/n")" ;;
esac
`

// fakeGh: CI's run 7 of any commit, passed; none with $FAKE/norun, failed with $FAKE/cifail;
// $ON_WATCH runs during the wait
const fakeGh = `#!/bin/sh
echo "gh $*" >>"$FAKE/calls"
case "$1 $2" in
"run list") [ -e "$FAKE/norun" ] || echo 7 ;;
"run watch")
	if [ -n "${ON_WATCH:-}" ]; then sh -c "$ON_WATCH"; fi
	[ ! -e "$FAKE/cifail" ] ;;
esac
`

const stubBuild = `#!/bin/sh
set -e
cd "$(dirname "$0")/.."
[ -z "${FAKE:-}" ] || echo "build $(git rev-parse --short HEAD)" >>"$FAKE/calls"
if [ -e BROKEN ]; then echo "build failed" >&2; exit 1; fi
mkdir -p bin web/dist/assets
printf 'built %s' "$(git rev-parse --short HEAD)" >bin/yoicks
chmod 755 bin/yoicks
echo 'const CACHE_VERSION = "herdr-yoicks-0123abcd";' >web/dist/sw.js
: >web/dist/assets/index-AbCd1234.js
`

func TestRedeploy(t *testing.T) {
	for _, tool := range []string{"git", "jq", "curl"} {
		if _, err := exec.LookPath(tool); err != nil {
			t.Skipf("needs %s", tool)
		}
	}
	script, err := os.ReadFile("redeploy.sh")
	if err != nil {
		t.Fatal(err)
	}
	env := append(os.Environ(), "GIT_CONFIG_GLOBAL=/dev/null", "GIT_CONFIG_NOSYSTEM=1",
		"GIT_AUTHOR_NAME=t", "GIT_AUTHOR_EMAIL=t@t", "GIT_COMMITTER_NAME=t", "GIT_COMMITTER_EMAIL=t@t")
	sh := func(t *testing.T, dir string, extra []string, name string, args ...string) (string, error) {
		t.Helper()
		cmd := exec.Command(name, args...)
		cmd.Dir, cmd.Env = dir, append(env, extra...)
		out, err := cmd.CombinedOutput()
		return string(out), err
	}
	must := func(t *testing.T, dir string, name string, args ...string) string {
		t.Helper()
		out, err := sh(t, dir, nil, name, args...)
		if err != nil {
			t.Fatalf("%s %v: %v\n%s", name, args, err, out)
		}
		return strings.TrimSpace(out)
	}
	write := func(t *testing.T, path, body string) {
		t.Helper()
		os.MkdirAll(filepath.Dir(path), 0o755)
		if err := os.WriteFile(path, []byte(body), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	read := func(path string) string { b, _ := os.ReadFile(path); return string(b) }

	// world: origin (bare), seed (pushes to it), prod (the linked clone, built and "running")
	type world struct{ seed, prod, fake string }
	setup := func(t *testing.T) world {
		root := t.TempDir()
		w := world{filepath.Join(root, "seed"), filepath.Join(root, "prod"), filepath.Join(root, "fake")}
		origin := filepath.Join(root, "origin.git")
		must(t, root, "git", "init", "-q", "--bare", "-b", "main", origin)
		must(t, root, "git", "clone", "-q", origin, w.seed)
		for path, body := range map[string]string{
			"herdr-plugin.toml":       "id = \"t.yoicks\"\nversion = \"1.0.0\"\n\n[[actions]]\nid = \"start\"\n",
			"scripts/redeploy.sh":     string(script),
			"scripts/plugin-build.sh": stubBuild,
			".gitignore":              "bin/\nweb/dist/\nweb/app.js\n", // tsc output by name, as before Vite
			"web/src/app.ts":          "",
		} {
			write(t, filepath.Join(w.seed, path), body)
		}
		must(t, w.seed, "git", "add", ".")
		must(t, w.seed, "git", "commit", "-qm", "init")
		must(t, w.seed, "git", "push", "-q", "origin", "HEAD:main")
		must(t, root, "git", "clone", "-q", origin, w.prod)
		must(t, w.prod, "sh", "scripts/plugin-build.sh")
		write(t, filepath.Join(w.fake, "herdr"), fakeHerdr)
		write(t, filepath.Join(w.fake, "gh"), fakeGh)
		write(t, filepath.Join(w.fake, "healthz"), `{"ok":true,"herdrConnected":true}`) // the bridge is up
		write(t, filepath.Join(w.fake, "api", "state"), `{"orchestrators":[{"name":"quiet","headless":{"status":"idle","queued":0}}]}`)
		write(t, filepath.Join(w.fake, "state", "herdr", "plugins", "t.yoicks", "token"), "t0ken-s3cret")
		return w
	}
	push := func(t *testing.T, w world, path, body string) string { // a new commit on origin/main
		write(t, filepath.Join(w.seed, path), body)
		must(t, w.seed, "git", "add", ".")
		must(t, w.seed, "git", "commit", "-qm", "change "+path)
		must(t, w.seed, "git", "push", "-q", "origin", "HEAD:main")
		return must(t, w.seed, "git", "rev-parse", "--short", "HEAD")
	}
	redeploy := func(t *testing.T, w world, ref string, extra ...string) (string, error) {
		os.Remove(filepath.Join(w.fake, "calls"))
		return sh(t, w.prod, append([]string{"FAKE=" + w.fake, "ROOT=" + w.prod,
			"REDEPLOY_HERDR=" + filepath.Join(w.fake, "herdr"), "REDEPLOY_GH=" + filepath.Join(w.fake, "gh"), "REDEPLOY_HEALTHZ=file://" + filepath.Join(w.fake, "healthz"),
			"REDEPLOY_HEALTHZ_WAIT=2", "REDEPLOY_POLL=0.1", "XDG_STATE_HOME=" + filepath.Join(w.fake, "state")}, extra...),
			"sh", append([]string{"scripts/redeploy.sh"}, strings.Fields(ref)...)...)
	}
	// left checks what a run leaves: no backup in bin/, no lock, no build worktree
	left := func(t *testing.T, w world) {
		t.Helper()
		got, _ := filepath.Glob(filepath.Join(w.prod, "bin", ".yoicks.*"))
		if lock := filepath.Join(w.prod, ".git", "yoicks-redeploy.lock"); read(filepath.Join(lock, "pid")) != "" {
			got = append(got, lock)
		}
		if wt := must(t, w.prod, "git", "worktree", "list"); strings.Count(wt, "\n") > 0 {
			got = append(got, wt)
		}
		if failed := filepath.Join(w.fake, "state", "herdr", "plugins", "t.yoicks", "deploy-failed"); read(failed) != "" {
			got = append(got, failed) // only a failure after the stop leaves one
		}
		if len(got) > 0 {
			t.Errorf("left %v", got)
		}
	}
	// refused checks a run that stops nothing: an error saying want, no action invoked, the
	// checkout back on main
	refused := func(t *testing.T, w world, out string, err error, want string) {
		t.Helper()
		if err == nil || !strings.Contains(out, want) {
			t.Errorf("err %v, want a refusal with %q:\n%s", err, want, out)
		}
		if calls := read(filepath.Join(w.fake, "calls")); strings.Contains(calls, "action invoke") {
			t.Errorf("refused, but invoked an action:\n%s", calls)
		}
		if head, _ := sh(t, w.prod, nil, "git", "rev-parse", "--abbrev-ref", "HEAD"); strings.TrimSpace(head) != "main" {
			t.Errorf("the checkout is at %s, not back on main", head)
		}
		left(t, w)
	}
	// restored checks a failure after the stop: non-zero, and the old binary running again
	restored := func(t *testing.T, w world, out string, err error, old string) {
		t.Helper()
		calls := read(filepath.Join(w.fake, "calls"))
		last := "" // the last binary started
		for _, line := range strings.Split(calls, "\n") {
			if strings.HasPrefix(line, "start ") {
				last = line
			}
		}
		if err == nil || last != "start "+old {
			t.Errorf("err %v, want a failure that starts %q last:\n%s\n%s", err, old, calls, out)
		}
		if got := read(filepath.Join(w.prod, "bin/yoicks")); got != old {
			t.Errorf("bin/yoicks = %q, want the old %q", got, old)
		}
		if _, err := os.Stat(filepath.Join(w.fake, "healthz")); err != nil {
			t.Error("the bridge is left down")
		}
		// the line the bridge wakes a Desk with as it starts
		if got := read(filepath.Join(w.fake, "state", "herdr", "plugins", "t.yoicks", "deploy-failed")); !strings.HasPrefix(got, "deploy of ") ||
			!strings.Contains(got, " (main) failed after the bridge was stopped: ") || !strings.HasSuffix(got, "; the bridge was started on its previous build again\n") {
			t.Errorf("deploy-failed = %q", got)
		}
	}

	t.Run("deploys main", func(t *testing.T) {
		w := setup(t)
		head := push(t, w, "README", "x")
		write(t, filepath.Join(w.prod, "web/app.js"), "") // ignored build output: removed
		out, err := redeploy(t, w, "main")
		if err != nil || !strings.Contains(out, "BUILD AbCd1234\nCACHE herdr-yoicks-0123abcd") {
			t.Fatalf("err %v, want BUILD and CACHE:\n%s", err, out)
		}
		if got := read(filepath.Join(w.prod, "bin/yoicks")); got != "built "+head {
			t.Errorf("bin/yoicks = %q, want built %s", got, head)
		}
		if _, err := os.Stat(filepath.Join(w.prod, "web/app.js")); err == nil {
			t.Error("the ignored web/app.js was left")
		}
		calls := read(filepath.Join(w.fake, "calls"))
		if !strings.Contains(calls, "t.yoicks.stop") || !strings.Contains(calls, "start built "+head) {
			t.Errorf("calls:\n%s", calls)
		}
		// the gate: CI's run of the deployed commit, checked before the stop
		gate := strings.Index(calls, "gh run list --workflow ci.yml --commit "+head)
		if gate < 0 || gate > strings.Index(calls, "gh run watch 7 --exit-status") || strings.Index(calls, "gh run watch") > strings.Index(calls, "t.yoicks.stop") {
			t.Errorf("want CI's run of %s checked before the stop:\n%s", head, calls)
		}
		// built while the old one runs: the stop comes after the build
		if b := strings.Index(calls, "build "+head); b < 0 || b > strings.Index(calls, "t.yoicks.stop") {
			t.Errorf("want the build before the stop:\n%s", calls)
		}
		if got := must(t, w.prod, "git", "rev-parse", "--abbrev-ref", "HEAD"); got != "main" {
			t.Errorf("the checkout is at %s, want main", got)
		}
		left(t, w)
	})
	t.Run("prints the BUILD and CACHE of its own build", func(t *testing.T) {
		w := setup(t)
		push(t, w, "README", "x")
		// another build in the checkout meanwhile (its web/dist is left as it is)
		stray := "mkdir -p '" + w.prod + "/web/dist/assets' && : >'" + w.prod + "/web/dist/assets/index-Stray.js' && " +
			"echo 'const CACHE_VERSION = \"herdr-yoicks-stray\";' >'" + w.prod + "/web/dist/sw.js'"
		out, err := redeploy(t, w, "main", "ON_STOP="+stray)
		if err != nil || !strings.Contains(out, "BUILD AbCd1234\nCACHE herdr-yoicks-0123abcd") {
			t.Fatalf("err %v, want its own BUILD and CACHE:\n%s", err, out)
		}
	})
	t.Run("refuses a commit CI hasn't passed, before the stop", func(t *testing.T) {
		for flag, want := range map[string]string{"norun": "no CI run of", "cifail": "CI run 7 of"} {
			w := setup(t)
			push(t, w, "README", "x")
			write(t, filepath.Join(w.fake, flag), "")
			out, err := redeploy(t, w, "main")
			refused(t, w, out, err, want)
		}
	})
	t.Run("checks the tree and main after the CI wait", func(t *testing.T) {
		for want, onWatch := range map[string]string{
			"M README":           "echo edited >README",
			"can't fast-forward": "git commit -q --allow-empty -m local",
		} {
			w := setup(t)
			write(t, filepath.Join(w.prod, "README"), "")
			must(t, w.prod, "git", "add", "README")
			must(t, w.prod, "git", "commit", "-qm", "readme")
			must(t, w.prod, "git", "push", "-q", "origin", "HEAD:main")
			must(t, w.seed, "git", "pull", "-q", "--ff-only")
			push(t, w, "other", "x")
			out, err := redeploy(t, w, "main", "ON_WATCH=cd '"+w.prod+"' && "+onWatch)
			refused(t, w, out, err, want)
		}
	})
	t.Run("a rollback doesn't ask CI", func(t *testing.T) {
		w := setup(t)
		old := must(t, w.seed, "git", "rev-parse", "--short", "HEAD")
		push(t, w, "README", "x")
		write(t, filepath.Join(w.fake, "cifail"), "")
		if out, err := redeploy(t, w, old); err != nil || strings.Contains(read(filepath.Join(w.fake, "calls")), "gh ") {
			t.Fatalf("err %v, calls:\n%s\n%s", err, read(filepath.Join(w.fake, "calls")), out)
		}
	})
	// bridge serves /healthz as the fake herdr's file says and, for the token, /api/state: the
	// next of states each read (the last one again once they run out), noted in calls as "state <n>"
	bridge := func(t *testing.T, w world, states ...string) string {
		n := 0
		srv := httptest.NewServer(http.HandlerFunc(func(rw http.ResponseWriter, r *http.Request) {
			switch r.URL.Path {
			case "/healthz":
				if b, err := os.ReadFile(filepath.Join(w.fake, "healthz")); err == nil {
					rw.Write(b)
					return
				}
			case "/api/state":
				if r.Header.Get("Authorization") != "Bearer t0ken-s3cret" {
					rw.WriteHeader(http.StatusUnauthorized)
					return
				}
				n++
				f, _ := os.OpenFile(filepath.Join(w.fake, "calls"), os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o644)
				f.WriteString("state " + strconv.Itoa(n) + "\n")
				f.Close()
				// and what the checkout runs meanwhile: bin/yoicks and the commit
				f, _ = os.OpenFile(filepath.Join(w.fake, "during"), os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o644)
				at, _ := sh(t, w.prod, nil, "git", "rev-parse", "--short", "HEAD") // (not must: off the test's goroutine)
				f.WriteString(read(filepath.Join(w.prod, "bin/yoicks")) + " " + at)
				f.Close()
				rw.Write([]byte(`{"orchestrators":[{"name":"personal","headless":null},{"name":"quiet","headless":{"status":"idle","queued":0}},` +
					`{"name":"pilot","headless":` + states[min(n, len(states))-1] + `}]}`))
				return
			}
			rw.WriteHeader(http.StatusNotFound)
		}))
		t.Cleanup(srv.Close)
		return "REDEPLOY_HEALTHZ=" + srv.URL + "/healthz"
	}
	const (
		free     = `{"status":"done","queued":0}`
		working  = `{"status":"working","queued":0}`
		queued   = `{"status":"idle","queued":1}`
		question = `{"status":"blocked","queued":0,"pending":{"id":"q","questions":[]}}`
		noQueued = `{"status":"idle"}` // a bridge from before queued: free
	)
	t.Run("waits for the Desks, after the build, right before the stop", func(t *testing.T) {
		w := setup(t)
		was := must(t, w.prod, "git", "rev-parse", "--short", "HEAD")
		head := push(t, w, "README", "x")
		// free only on two looks in a row: a turn's end with a message behind it reads done meanwhile
		out, err := redeploy(t, w, "main", bridge(t, w, working, queued, free, question, free, noQueued))
		if err != nil {
			t.Fatalf("err %v:\n%s", err, out)
		}
		for _, want := range []string{"waiting: pilot is working", "waiting: pilot has a wake-up queued", "waiting: pilot is at a question"} {
			if !strings.Contains(out, want) {
				t.Errorf("want %q:\n%s", want, out)
			}
		}
		if strings.Contains(out, "quiet") || strings.Contains(out, "personal") {
			t.Errorf("named a free Desk:\n%s", out)
		}
		calls := read(filepath.Join(w.fake, "calls"))
		if !strings.Contains(calls, "build "+head+"\nstate 1\n") || !strings.Contains(calls, "state 6\nplugin action invoke t.yoicks.stop") || strings.Contains(calls, "state 7") {
			t.Errorf("want the build, six looks, then the stop:\n%s", calls)
		}
		// until the stop, the checkout and bin/yoicks are the running bridge's
		if during := read(filepath.Join(w.fake, "during")); during != strings.Repeat("built "+was+" "+was+"\n", 6) {
			t.Errorf("bin/yoicks and HEAD at each look:\n%s", during)
		}
		if got := read(filepath.Join(w.prod, "bin/yoicks")); got != "built "+head {
			t.Errorf("bin/yoicks = %q, want built %s", got, head)
		}
		left(t, w)
	})
	t.Run("gives up, stopping nothing, while a Desk stays busy or can't be read", func(t *testing.T) {
		for want, extra := range map[string]func(t *testing.T, w world) []string{
			"after 1s, still: pilot is working. Not stopping": func(t *testing.T, w world) []string { return []string{bridge(t, w, working)} },
			"still: the Desks can't be read (GET /api/state failed)": func(t *testing.T, w world) []string {
				write(t, filepath.Join(w.fake, "state", "herdr", "plugins", "t.yoicks", "token"), "wrong")
				return []string{bridge(t, w, free)}
			},
		} {
			w := setup(t)
			old := read(filepath.Join(w.prod, "bin/yoicks"))
			push(t, w, "README", "x")
			out, err := redeploy(t, w, "main", append(extra(t, w), "REDEPLOY_IDLE_WAIT=1")...)
			refused(t, w, out, err, want)
			if !strings.Contains(out, "with --force") {
				t.Errorf("want --force named:\n%s", out)
			}
			if got := read(filepath.Join(w.prod, "bin/yoicks")); got != old {
				t.Errorf("bin/yoicks = %q, want the old %q", got, old)
			}
			if strings.Contains(out, "t0ken-s3cret") || strings.Contains(out, "wrong") {
				t.Errorf("the token is in the output:\n%s", out)
			}
		}
	})
	t.Run("--force doesn't wait", func(t *testing.T) {
		w := setup(t)
		head := push(t, w, "README", "x")
		out, err := redeploy(t, w, "--force main", bridge(t, w, working))
		if err != nil || !strings.Contains(out, "--force: not waiting (pilot is working)") {
			t.Fatalf("err %v:\n%s", err, out)
		}
		if got := read(filepath.Join(w.prod, "bin/yoicks")); got != "built "+head {
			t.Errorf("bin/yoicks = %q, want built %s", got, head)
		}
	})
	t.Run("a bridge that isn't answering has no Desk to wait for", func(t *testing.T) {
		w := setup(t)
		head := push(t, w, "README", "x")
		os.Remove(filepath.Join(w.fake, "healthz"))
		if out, err := redeploy(t, w, "main"); err != nil || read(filepath.Join(w.prod, "bin/yoicks")) != "built "+head {
			t.Fatalf("err %v:\n%s", err, out)
		}
	})
	t.Run("one at a time", func(t *testing.T) {
		for pid, runs := range map[int]bool{os.Getpid(): false, 1 << 30: true} { // one running, one gone
			w := setup(t)
			push(t, w, "README", "x")
			write(t, filepath.Join(w.prod, ".git", "yoicks-redeploy.lock", "pid"), strconv.Itoa(pid))
			out, err := redeploy(t, w, "main")
			if runs && err != nil {
				t.Errorf("a stale lock: err %v:\n%s", err, out)
			}
			if !runs {
				if err == nil || !strings.Contains(out, "another redeploy (pid "+strconv.Itoa(pid)+") is running") {
					t.Errorf("err %v, want a refusal:\n%s", err, out)
				}
				if read(filepath.Join(w.prod, ".git", "yoicks-redeploy.lock", "pid")) == "" {
					t.Error("took the other's lock away")
				}
			}
		}
	})
	t.Run("refuses another checkout", func(t *testing.T) {
		w := setup(t)
		out, err := redeploy(t, w, "main", "ROOT="+w.seed)
		refused(t, w, out, err, "not this checkout")
	})
	t.Run("refuses a manifest change", func(t *testing.T) {
		w := setup(t)
		push(t, w, "herdr-plugin.toml", "id = \"t.yoicks\"\nversion = \"2.0.0\"\n")
		out, err := redeploy(t, w, "main")
		refused(t, w, out, err, "herdr-plugin.toml differs")
	})
	t.Run("refuses a dirty tree", func(t *testing.T) {
		w := setup(t)
		push(t, w, ".gitignore", "bin/\nweb/dist/\n") // a commit since Vite: web/app.js isn't ignored
		must(t, w.prod, "git", "pull", "-q", "--ff-only")
		write(t, filepath.Join(w.prod, "web/app.js"), "mine") // beside web/src/app.ts, yet not build output
		out, err := redeploy(t, w, "main")
		refused(t, w, out, err, "?? web/app.js")
		if read(filepath.Join(w.prod, "web/app.js")) != "mine" {
			t.Error("web/app.js was deleted")
		}
	})
	t.Run("refuses an ignore file changed locally", func(t *testing.T) {
		for change, ignore := range map[string]struct{ path, body string }{
			"M .gitignore":      {".gitignore", "bin/\nweb/dist/\nweb/app.js\nweb/mine.js\n"},
			"?? web/.gitignore": {"web/.gitignore", "*.js\n"},
			"web/.gitignore":    {"web/.gitignore", "*\n"}, // ignores itself: git status shows nothing
		} {
			w := setup(t)
			write(t, filepath.Join(w.prod, ignore.path), ignore.body)
			write(t, filepath.Join(w.prod, "web/mine.js"), "mine") // ignored only by that change
			out, err := redeploy(t, w, "main")
			refused(t, w, out, err, change)
			if read(filepath.Join(w.prod, "web/mine.js")) != "mine" {
				t.Errorf("%s: web/mine.js was deleted", change)
			}
		}
	})
	t.Run("refuses a main that can't fast-forward, before the stop", func(t *testing.T) {
		w := setup(t)
		push(t, w, "README", "x")
		must(t, w.prod, "git", "commit", "-q", "--allow-empty", "-m", "local")
		out, err := redeploy(t, w, "main")
		refused(t, w, out, err, "can't fast-forward")
	})
	t.Run("refuses a commit that doesn't build, stopping nothing", func(t *testing.T) {
		w := setup(t)
		old := read(filepath.Join(w.prod, "bin/yoicks"))
		push(t, w, "BROKEN", "")
		out, err := redeploy(t, w, "main")
		refused(t, w, out, err, "the build failed: nothing was stopped")
		if got := read(filepath.Join(w.prod, "bin/yoicks")); got != old {
			t.Errorf("bin/yoicks = %q, want the old %q", got, old)
		}
		if _, err := os.Stat(filepath.Join(w.prod, "BROKEN")); err == nil {
			t.Error("the checkout moved")
		}
	})
	t.Run("restarts the old binary when main moves during the stop", func(t *testing.T) {
		w := setup(t)
		old := read(filepath.Join(w.prod, "bin/yoicks"))
		push(t, w, "README", "x")
		out, err := redeploy(t, w, "main", "ON_STOP=git -C '"+w.prod+"' commit -q --allow-empty -m race")
		restored(t, w, out, err, old)
	})
	t.Run("restarts the old binary when the checkout changes during the stop", func(t *testing.T) {
		for name, onStop := range map[string]func(w world) string{
			// a newer commit lands, and local main is fast-forwarded to it
			"main moved": func(w world) string {
				return "git -C '" + w.seed + "' commit -q --allow-empty -m next && git -C '" + w.seed +
					"' push -q origin HEAD:main && git -C '" + w.prod + "' pull -q --ff-only"
			},
			"file edited": func(w world) string { return "echo edited >'" + filepath.Join(w.prod, "herdr-plugin.toml") + "'" },
		} {
			w := setup(t)
			old := read(filepath.Join(w.prod, "bin/yoicks"))
			push(t, w, "README", "x")
			out, err := redeploy(t, w, "main", "ON_STOP="+onStop(w))
			restored(t, w, out, err, old)
			if !strings.Contains(out, "something moved it") {
				t.Errorf("%s: want the changed checkout named:\n%s", name, out)
			}
		}
	})
	t.Run("restores the old binary when the new one isn't healthy", func(t *testing.T) {
		w := setup(t)
		old := read(filepath.Join(w.prod, "bin/yoicks"))
		head := push(t, w, "README", "x")
		write(t, filepath.Join(w.fake, "unhealthy"), "") // the next start never gets healthy
		out, err := redeploy(t, w, "main")
		restored(t, w, out, err, old)
		if calls := read(filepath.Join(w.fake, "calls")); !strings.Contains(calls, "start built "+head) {
			t.Errorf("the new binary never started:\n%s", calls)
		}
	})
}
