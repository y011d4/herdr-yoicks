package scripts

// claude-versions.sh on made-up matrix results and a made-up list (weigh), and with a fake gh that answers `issue list`
// from $FAKE_ISSUES through the script's own --jq and logs every call (issue). No GitHub.

import (
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

const fakeIssueGh = `#!/bin/sh
echo "$*" >>"$FAKE/calls"
for a; do
	case $prev in
	--jq) [ "$1 $2" = "issue list" ] && printf '%s' "$FAKE_ISSUES" | jq -r "$a" ;;
	--body-file) cat "$a" >"$FAKE/body" ;;
	esac
	prev=$a
done
`

func TestClaudeVersions(t *testing.T) {
	script, err := os.ReadFile("claude-versions.sh")
	if err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	repo, bin := filepath.Join(dir, "repo"), filepath.Join(dir, "bin")
	for path, body := range map[string]string{filepath.Join(repo, "scripts", "claude-versions.sh"): string(script),
		filepath.Join(repo, "internal", "app", "claude-versions.txt"): "# the supported list\n\n1.0.1\n1.0.2\n1.0.3\n1.0.9\n",
		filepath.Join(bin, "gh"): fakeIssueGh} {
		os.MkdirAll(filepath.Dir(path), 0o755)
		if err := os.WriteFile(path, []byte(body), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	run := func(t *testing.T, issues string, args ...string) string {
		t.Helper()
		cmd := exec.Command("sh", append([]string{filepath.Join(repo, "scripts", "claude-versions.sh")}, args...)...)
		cmd.Env = append(os.Environ(), "PATH="+bin+":"+os.Getenv("PATH"), "FAKE="+dir, "FAKE_ISSUES="+issues)
		out, err := cmd.Output()
		if err != nil {
			t.Fatalf("%v: %v %s", args, err, out)
		}
		return string(out)
	}
	type advice struct{ Status, Title, Body string }
	// weigh <last> <version:failed items, comma-separated, or nothing for a pass>…
	weigh := func(t *testing.T, last string, results ...string) advice {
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
		var a advice
		if out := run(t, "", "weigh", path, last); json.Unmarshal([]byte(out), &a) != nil {
			t.Fatalf("not JSON: %s", out)
		}
		return a
	}
	last := `["1.0.2","1.0.3","1.0.9","1.0.10"]` // the newest by number, 1.0.10 after 1.0.9

	t.Run("weigh", func(t *testing.T) {
		// what the list should hold, the newest by number: holds, add + drop, a failing one kept or not added
		if a := weigh(t, `["1.0.1","1.0.2","1.0.3","1.0.9"]`, "1.0.1:", "1.0.2:", "1.0.3:", "1.0.9:"); a.Status != "holds" ||
			a.Body != "It holds what it should, the last 10 versions that passed: 1.0.1 1.0.2 1.0.3 1.0.9." {
			t.Errorf("holds: %+v", a)
		}
		a := weigh(t, last, "1.0.1:", "1.0.2:", "1.0.3:headless:start,tui:ask `@x](y)", "1.0.9:", "1.0.10:")
		if a.Status != "change" || a.Title != "Claude Code versions: add 1.0.10; drop 1.0.1; failing 1.0.3" {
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
			if a.Status != "none" || a.Title != "" || a.Body == "" {
				t.Errorf("%s: %+v", name, a)
			}
		}
		// a failed item after which the rest was not reached is a verdict
		if a = weigh(t, last, "1.0.1:", "1.0.2:", "1.0.3:headless:start,headless:incomplete", "1.0.9:", "1.0.10:"); a.Status != "change" {
			t.Errorf("failed, then incomplete: %+v", a)
		}
	})

	t.Run("issue", func(t *testing.T) {
		calls := func() string { b, _ := os.ReadFile(filepath.Join(dir, "calls")); os.Remove(filepath.Join(dir, "calls")); return string(b) }
		save := func(a advice) string {
			path := filepath.Join(dir, "advice.json")
			b, _ := json.Marshal(map[string]string{"status": strings.ToLower(a.Status), "title": a.Title, "body": a.Body})
			os.WriteFile(path, b, 0o644)
			return path
		}
		issues := func(list ...string) string { // number:author, newest first as gh lists them
			var out []string
			for _, i := range list {
				n, author, _ := strings.Cut(i, ":")
				out = append(out, fmt.Sprintf(`{"number":%s,"author":{"login":%q}}`, n, author))
			}
			return "[" + strings.Join(out, ",") + "]"
		}
		const list = "issue list --label claude-versions --state open --json number,author --jq .[] | select(.author.login == \"app/github-actions\") | .number\n"
		change := save(advice{"change", "Claude Code versions: add 1.0.10", "It should change …\n\n- add 1.0.10"})
		const url = "https://github.com/o/r/actions/runs/1"

		// none open (another's issue with the label is no match): the label, then the issue
		run(t, issues("7:someone"), "issue", change, url)
		if got := calls(); got != list+"label create claude-versions --color c5def5 --description The supported Claude Code versions should change (claude-matrix.yml) --force\n"+
			"issue create --title Claude Code versions: add 1.0.10 --label claude-versions --body-file "+bodyFile(got)+"\n" {
			t.Errorf("none open:\n%s", got)
		}
		body, _ := os.ReadFile(filepath.Join(dir, "body"))
		if !strings.HasPrefix(string(body), "A [run of the Claude Code matrix]("+url+") weighed the supported list") || !strings.Contains(string(body), "\n\nIt should change …\n\n- add 1.0.10\n\nA PR that makes") {
			t.Errorf("body:\n%s", body)
		}
		// open ones: the oldest edited, nothing created
		run(t, issues("9:app/github-actions", "7:someone", "5:app/github-actions"), "issue", change, url)
		if got := calls(); got != list+"issue edit 5 --title Claude Code versions: add 1.0.10 --body-file "+bodyFile(got)+"\n" {
			t.Errorf("open:\n%s", got)
		}
		// holds: each of them closed; none: nothing
		run(t, issues("9:app/github-actions", "7:someone", "5:app/github-actions"), "issue", save(advice{Status: "holds"}), url)
		if got := calls(); got != list+"issue close 9 --comment The supported list holds what it should again ([run]("+url+")).\n"+
			"issue close 5 --comment The supported list holds what it should again ([run]("+url+")).\n" {
			t.Errorf("holds:\n%s", got)
		}
		run(t, issues("5:app/github-actions"), "issue", save(advice{Status: "none"}), url)
		if got := calls(); got != list {
			t.Errorf("none:\n%s", got)
		}
	})
}

// bodyFile is the --body-file path gh was given (a temp file of the script's).
func bodyFile(calls string) string {
	_, after, _ := strings.Cut(calls, "--body-file ")
	path, _, _ := strings.Cut(after, "\n")
	return path
}
