package scripts

// claude-versions.sh on made-up matrix results and a made-up list (weigh), and with a fake gh that answers `issue list`
// and `pr list` from $FAKE_ISSUES and $FAKE_PRS through the script's own --jq and logs every call with the token it
// got, against a bare repository on disk as GitHub's (pr, issue, as the workflow's jobs run them). No GitHub.

import (
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
)

const fakeVersionsGh = `#!/bin/sh
echo "[$GH_TOKEN] $*" >>"$FAKE/calls"
for a; do
	case $prev in
	--jq)
		case "$1 $2" in
		"issue list") printf '%s' "$FAKE_ISSUES" | jq -r "$a" ;;
		"pr list") printf '%s' "$FAKE_PRS" | jq -r "$a" ;;
		esac ;;
	--body-file) cat "$a" >"$FAKE/body-$1" ;;
	esac
	prev=$a
done
if [ "$1 $2" = "pr create" ]; then echo https://github.com/o/r/pull/50; fi
`

func TestClaudeVersions(t *testing.T) {
	script, err := os.ReadFile("claude-versions.sh")
	if err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	repo, bin := filepath.Join(dir, "repo"), filepath.Join(dir, "bin")
	const list = "# the supported list\n\n1.0.1\n1.0.2\n1.0.3\n1.0.9\n"
	for path, body := range map[string]string{filepath.Join(repo, "scripts", "claude-versions.sh"): string(script),
		filepath.Join(repo, "internal", "app", "claude-versions.txt"): list,
		filepath.Join(bin, "gh"): fakeVersionsGh} {
		os.MkdirAll(filepath.Dir(path), 0o755)
		if err := os.WriteFile(path, []byte(body), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	// no git config of the user's (hooks, signing)
	env := append(os.Environ(), "PATH="+bin+":"+os.Getenv("PATH"), "FAKE="+dir, "GIT_CONFIG_GLOBAL=/dev/null", "GIT_CONFIG_NOSYSTEM=1")
	var outs strings.Builder // every output, stderr too
	// run: its stdout (stderr goes to outs only)
	run := func(t *testing.T, extra []string, args ...string) (string, error) {
		t.Helper()
		cmd := exec.Command("sh", append([]string{filepath.Join(repo, "scripts", "claude-versions.sh")}, args...)...)
		cmd.Env = append(env, extra...)
		var stdout, stderr strings.Builder
		cmd.Stdout, cmd.Stderr = &stdout, &stderr
		err := cmd.Run()
		outs.WriteString(stdout.String() + stderr.String())
		return stdout.String() + stderr.String(), err
	}
	// weigh <last> <version:failed items, comma-separated, or nothing for a pass>…: its output, as it is
	weighed := func(t *testing.T, last string, results ...string) []byte {
		t.Helper()
		var r []map[string]any
		for _, res := range results {
			v, items, _ := strings.Cut(res, ":")
			failed := []string{}
			if items != "" {
				failed = strings.Split(items, ",")
			}
			r = append(r, map[string]any{"version": v, "ok": len(failed) == 0, "failed": failed})
		}
		b, _ := json.Marshal(r)
		path := filepath.Join(dir, "results.json")
		os.WriteFile(path, b, 0o644)
		out, err := run(t, nil, "weigh", path, last)
		if err != nil {
			t.Fatalf("weigh: %v %s", err, out)
		}
		return []byte(out)
	}
	type advice struct {
		Status, Title, Body      string
		List, Add, Drop, Failing []string
	}
	weigh := func(t *testing.T, last string, results ...string) advice {
		t.Helper()
		var a advice
		if out := weighed(t, last, results...); json.Unmarshal(out, &a) != nil {
			t.Fatalf("not JSON: %s", out)
		}
		return a
	}
	last := `["1.0.2","1.0.3","1.0.9","1.0.10"]` // the newest by number, 1.0.10 after 1.0.9

	t.Run("weigh", func(t *testing.T) {
		// what the list should hold, the newest by number: holds, add + drop, a failing one kept or not added
		if a := weigh(t, `["1.0.1","1.0.2","1.0.3","1.0.9"]`, "1.0.1:", "1.0.2:", "1.0.3:", "1.0.9:"); a.Status != "holds" ||
			a.Body != "It holds what it should, the last 10 versions that passed: 1.0.1 1.0.2 1.0.3 1.0.9." || strings.Join(a.List, " ") != "1.0.1 1.0.2 1.0.3 1.0.9" {
			t.Errorf("holds: %+v", a)
		}
		a := weigh(t, last, "1.0.1:", "1.0.2:", "1.0.3:headless:start,tui:ask `@x](y)", "1.0.9:", "1.0.10:")
		if a.Status != "change" || a.Title != "Claude Code versions: add 1.0.10; drop 1.0.1; failing 1.0.3" ||
			fmt.Sprint(a.List, a.Add, a.Drop, a.Failing) != "[1.0.2 1.0.3 1.0.9 1.0.10] [1.0.10] [1.0.1] [1.0.3]" {
			t.Errorf("change: %+v", a)
		}
		for _, want := range []string{"\n- add 1.0.10\n- drop 1.0.1 (no longer among the last 10)\n",
			"\n- 1.0.3 failed `headless:start`, `tui:ask ??x??y?`: listed, kept\n", // an item's odd characters never reach the markdown
			"\n```\n1.0.2\n1.0.3\n1.0.9\n1.0.10\n```"} {
			if !strings.Contains(a.Body, want) {
				t.Errorf("no %q in\n%s", want, a.Body)
			}
		}
		if a = weigh(t, last, "1.0.1:", "1.0.2:", "1.0.3:", "1.0.9:", "1.0.10:tui:ask"); a.Status != "change" ||
			a.Title != "Claude Code versions: drop 1.0.1; failing 1.0.10" || !strings.Contains(a.Body, "\n- 1.0.10 failed `tui:ask`: not added\n") ||
			!strings.HasSuffix(a.Body, "\n```\n1.0.2\n1.0.3\n1.0.9\n```") {
			t.Errorf("a new version failing: %+v", a)
		}
		// all of the last 10 failing the same item: the check more likely than Claude Code; nothing passed, the listed kept
		a = weigh(t, last, "1.0.1:", "1.0.2:tui:ask", "1.0.3:tui:ask,headless:start", "1.0.9:tui:ask", "1.0.10:tui:ask")
		if a.Title != "Claude Code versions: drop 1.0.1; failing 1.0.2 1.0.3 1.0.9 1.0.10" ||
			!strings.Contains(a.Body, "\n- every one of the last 10 failed `tui:ask`: the check itself") || !strings.HasSuffix(a.Body, "\n```\n1.0.2\n1.0.3\n1.0.9\n```") {
			t.Errorf("every one failing: %+v", a)
		}
		if a = weigh(t, last, "1.0.2:tui:ask", "1.0.3:headless:start", "1.0.9:", "1.0.10:"); strings.Contains(a.Body, "every one") {
			t.Errorf("no item failed everywhere: %s", a.Body)
		}
		// no advice: versions given by hand, one with no verdict (no result, only incomplete), nothing to propose
		for name, a := range map[string]advice{
			"by hand":    weigh(t, `[]`, "1.0.3:tui:ask"),
			"no result":  weigh(t, last, "1.0.2:", "1.0.3:", "1.0.9:no result", "1.0.10:"),
			"incomplete": weigh(t, last, "1.0.2:", "1.0.3:headless:incomplete,tui:incomplete", "1.0.9:", "1.0.10:"),
			"nothing":    weigh(t, `["1.0.10","1.0.11"]`, "1.0.10:tui:ask", "1.0.11:tui:ask"),
		} {
			if a.Status != "none" || a.Title != "" || a.Body == "" || a.List != nil {
				t.Errorf("%s: %+v", name, a)
			}
		}
		// a failed item after which the rest was not reached is a verdict
		if a = weigh(t, last, "1.0.1:", "1.0.2:", "1.0.3:headless:start,headless:incomplete", "1.0.9:", "1.0.10:"); a.Status != "change" {
			t.Errorf("failed, then incomplete: %+v", a)
		}
	})

	t.Run("propose", func(t *testing.T) {
		// GitHub's repository: main with the list and fakeclaude's default version, the newest listed
		srv, seed := filepath.Join(dir, "srv"), filepath.Join(dir, "seed")
		git := func(t *testing.T, args ...string) string {
			t.Helper()
			cmd := exec.Command("git", append([]string{"-c", "user.name=t", "-c", "user.email=t@example.invalid"}, args...)...)
			cmd.Env = env
			out, err := cmd.CombinedOutput()
			if err != nil {
				t.Fatalf("git %v: %v %s", args, err, out)
			}
			return strings.TrimSpace(string(out))
		}
		bare := filepath.Join(srv, "o", "r")
		git(t, "init", "-q", "--bare", "-b", "main", bare)
		git(t, "init", "-q", "-b", "main", seed)
		commit := func(t *testing.T, path, body string) string {
			t.Helper()
			os.MkdirAll(filepath.Dir(filepath.Join(seed, path)), 0o755)
			os.WriteFile(filepath.Join(seed, path), []byte(body), 0o644)
			git(t, "-C", seed, "add", path)
			git(t, "-C", seed, "commit", "-qm", "change "+path)
			git(t, "-C", seed, "push", "-q", bare, "main")
			return git(t, "-C", seed, "rev-parse", "HEAD")
		}
		const fakeMain = "package main\n\n// a supported one\nvar defaultVersion = \"1.0.9\"\n"
		commit(t, "tools/fakeclaude/main.go", fakeMain)
		main := commit(t, "internal/app/claude-versions.txt", list)
		head := func() string { // the bot branch's commit, or ""
			out, _ := exec.Command("git", "-C", bare, "rev-parse", "-q", "--verify", "refs/heads/bot/claude-versions").Output()
			return strings.TrimSpace(string(out))
		}

		const url = "https://github.com/o/r/actions/runs/1"
		const results = "| Version | Listed | Desk | Worker | Failed items |\n|---|---|---|---|---|\n| [1.0.10](https://github.com/o/r/actions/runs/1/job/2) | no | pass 1.0s | pass 2.0s |  |\n"
		advise := func(t *testing.T, last string, rs ...string) string {
			t.Helper()
			var a map[string]any
			json.Unmarshal(weighed(t, last, rs...), &a)
			a["results"] = results
			b, _ := json.Marshal(a)
			path := filepath.Join(dir, "advice.json")
			os.WriteFile(path, b, 0o644)
			return path
		}
		bodyFile := regexp.MustCompile(`--body-file \S+`)
		calls := func() string {
			b, _ := os.ReadFile(filepath.Join(dir, "calls"))
			os.Remove(filepath.Join(dir, "calls"))
			return bodyFile.ReplaceAllString(string(b), "--body-file BODY")
		}
		body := func(cmd string) string { b, _ := os.ReadFile(filepath.Join(dir, "body-"+cmd)); return string(b) }
		// propose: the jobs, as the workflow runs them: pr (with the App: its token, the link it printed), then issue
		propose := func(t *testing.T, app bool, issues, prs, advice string) {
			t.Helper()
			extra := []string{"GH_TOKEN=actions", "GH_REPO=o/r", "GITHUB_SERVER_URL=file://" + srv, "FAKE_ISSUES=" + issues, "FAKE_PRS=" + prs}
			link := ""
			if app {
				cmd := exec.Command("sh", filepath.Join(repo, "scripts", "claude-versions.sh"), "pr", advice, url)
				cmd.Env = append(append(env, extra...), "PR_TOKEN=app-secret")
				var stderr strings.Builder
				cmd.Stderr = &stderr
				out, err := cmd.Output()
				outs.WriteString(string(out) + stderr.String())
				if err != nil {
					t.Fatalf("pr: %v %s", err, stderr.String())
				}
				link = strings.TrimSpace(string(out))
			}
			if out, err := run(t, append(extra, "PR_JOB=success", fmt.Sprint("APP=", app), "PR="+link), "issue", advice, url); err != nil {
				t.Fatalf("issue: %v %s", err, out)
			}
		}
		const issueList = "[actions] issue list --label claude-versions --state open --json number,author --jq .[] | select(.author.login == \"app/github-actions\") | .number\n"
		const prList = "[app-secret] pr list --head bot/claude-versions --base main --state open --json url,isCrossRepository --jq .[] | select(.isCrossRepository | not) | .url\n"
		const newIssue = "[actions] label create claude-versions --color c5def5 --description The supported Claude Code versions should change (claude-matrix.yml) --force\n" +
			"[actions] issue create --title %s --label claude-versions --body-file BODY\n"
		const openPR = `[{"url":"https://github.com/o/r/pull/50","isCrossRepository":false},{"url":"https://github.com/o/r/pull/51","isCrossRepository":true}]`
		change := advise(t, last, "1.0.1:", "1.0.2:", "1.0.3:", "1.0.9:", "1.0.10:")
		const title = "chore: supported claude code versions, add 1.0.10; drop 1.0.1"

		// no App: the issue as before, saying so; no branch, no PR
		propose(t, false, "[]", "[]", change)
		if got := calls(); got != issueList+fmt.Sprintf(newIssue, "Claude Code versions: add 1.0.10; drop 1.0.1") || head() != "" {
			t.Errorf("no App:\n%s", got)
		}
		for _, want := range []string{"A [run of the Claude Code matrix](" + url + ") weighed", "\n- add 1.0.10\n", results,
			"**No PR**: the GitHub App that makes it isn't configured (the `claude-versions` environment's secrets"} {
			if !strings.Contains(body("issue"), want) {
				t.Errorf("no %q in the issue:\n%s", want, body("issue"))
			}
		}
		// no pr job (a run not on main), or one that failed: the issue says so
		for job, want := range map[string]string{"skipped": "**No PR**: only a run on main, nightly or by hand, makes one.",
			"failure": "**No PR**: its job (`pr`) failed: see the run."} {
			if out, err := run(t, []string{"GH_TOKEN=actions", "FAKE_ISSUES=[]", "PR_JOB=" + job}, "issue", change, url); err != nil || !strings.Contains(body("issue"), want) {
				t.Errorf("%s: %v %s\n%s", job, err, out, body("issue"))
			}
			calls()
		}

		// the App: the branch on main with the list and fakeclaude's default its newest, the PR opened with its token
		// (another's issue with the label is no match), GitHub Actions' issue closed with the workflow's
		propose(t, true, `[{"number":7,"author":{"login":"someone"}},{"number":5,"author":{"login":"app/github-actions"}}]`, "[]", change)
		if got := calls(); got != prList+"[app-secret] pr create --base main --head bot/claude-versions --title "+title+" --body-file BODY\n"+
			issueList+"[actions] issue close 5 --comment The PR https://github.com/o/r/pull/50 proposes the list now, failing versions included ([run]("+url+")).\n" {
			t.Errorf("the App:\n%s", got)
		}
		first := head()
		if got := git(t, "-C", bare, "log", "-1", "--format=%s|%an|%P", first); got != title+"|github-actions[bot]|"+main {
			t.Errorf("the commit: %s", got)
		}
		if got := git(t, "-C", bare, "show", first+":internal/app/claude-versions.txt"); got != "# the supported list\n\n1.0.2\n1.0.3\n1.0.9\n1.0.10" {
			t.Errorf("the list:\n%s", got)
		}
		if got := git(t, "-C", bare, "show", first+":tools/fakeclaude/main.go"); got != strings.TrimSpace(strings.Replace(fakeMain, "1.0.9", "1.0.10", 1)) {
			t.Errorf("fakeclaude:\n%s", got)
		}
		for _, want := range []string{"A [run of the Claude Code matrix](" + url + ") weighed", "\n- add 1.0.10\n", results, "force-pushes `bot/claude-versions`"} {
			if !strings.Contains(body("pr"), want) {
				t.Errorf("no %q in the PR:\n%s", want, body("pr"))
			}
		}

		// the same proposal, main moved on: the PR (this repository's, not a fork's) edited, the branch left as it is
		main = commit(t, "README.md", "moved on\n")
		propose(t, true, "[]", openPR, change)
		if got := calls(); got != prList+"[app-secret] pr edit https://github.com/o/r/pull/50 --title "+title+" --body-file BODY\n"+issueList || head() != first {
			t.Errorf("the same proposal:\n%s", got)
		}
		// a new one: the branch force-pushed, on main as it is now
		propose(t, true, "[]", openPR, advise(t, `["1.0.2","1.0.3","1.0.9","1.0.10","1.0.11"]`, "1.0.2:", "1.0.3:", "1.0.9:", "1.0.10:", "1.0.11:"))
		if got := calls(); got != prList+"[app-secret] pr edit https://github.com/o/r/pull/50 --title chore: supported claude code versions, add 1.0.10 1.0.11; drop 1.0.1 --body-file BODY\n"+issueList ||
			git(t, "-C", bare, "rev-parse", head()+"^") != main || !strings.Contains(git(t, "-C", bare, "show", head()+":tools/fakeclaude/main.go"), `"1.0.11"`) {
			t.Errorf("a new proposal:\n%s", got)
		}

		// main holds the list, one of it failing: the PR closed, its branch deleted; the issue flags the version
		propose(t, true, "[]", openPR, advise(t, `["1.0.1","1.0.2","1.0.3","1.0.9"]`, "1.0.1:", "1.0.2:", "1.0.3:tui:ask", "1.0.9:"))
		if got := calls(); got != prList+"[app-secret] pr close https://github.com/o/r/pull/50 --delete-branch --comment main holds the list this PR proposed ([run]("+url+")).\n"+
			issueList+fmt.Sprintf(newIssue, "Claude Code versions: failing 1.0.3") || !strings.Contains(body("issue"), "The list needs no change, so there is no PR") {
			t.Errorf("only failing:\n%s\n%s", got, body("issue"))
		}
		// holds: the PR and the issue closed; none: nothing at all
		holds := advise(t, `["1.0.1","1.0.2","1.0.3","1.0.9"]`, "1.0.1:", "1.0.2:", "1.0.3:", "1.0.9:")
		propose(t, true, `[{"number":5,"author":{"login":"app/github-actions"}}]`, openPR, holds)
		if got := calls(); got != prList+"[app-secret] pr close https://github.com/o/r/pull/50 --delete-branch --comment main holds the list this PR proposed ([run]("+url+")).\n"+
			issueList+"[actions] issue close 5 --comment Nothing left to say: the supported list holds what it should ([run]("+url+")).\n" {
			t.Errorf("holds:\n%s", got)
		}
		propose(t, true, "[]", openPR, advise(t, `[]`, "1.0.3:tui:ask"))
		if got := calls(); got != "" {
			t.Errorf("none:\n%s", got)
		}
		// advice with anything but versions in its lists is refused before anything
		for _, bad := range []string{`{"status":"change","list":["1.0.1/;e"]}`, `{"status":"change","list":["1.0.1"],"add":["1.0.1 x"]}`,
			`{"status":"change"}`, `{"status":"other","list":["1.0.1"]}`} {
			os.WriteFile(filepath.Join(dir, "bad.json"), []byte(bad), 0o644)
			for _, cmd := range []string{"pr", "issue"} {
				if out, err := run(t, []string{"PR_TOKEN=app-secret", "GH_REPO=o/r"}, cmd, filepath.Join(dir, "bad.json"), url); err == nil || calls() != "" {
					t.Errorf("%s %s: %v %s", cmd, bad, err, out)
				}
			}
		}
		// the token reaches gh's PR calls and git's credential helper only, never the output
		if strings.Contains(outs.String(), "app-secret") {
			t.Errorf("the token in the output:\n%s", outs.String())
		}
	})
}
