package app

// A Desk whose desk.json says how it runs (billing, command, tools: desk.OrchestratorDef), and that none of them
// weakens what every other Desk is checked for.

import (
	"bufio"
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/y011d4/herdr-yoicks/internal/desk"
	"github.com/y011d4/herdr-yoicks/internal/model"
)

// wrapper is a command that runs the fake claude with what it is given after its own first word, `-q`, its calls noted
// in the file it returns too; before is more of its script.
func wrapper(t *testing.T, before string) (command []string, calls string) {
	t.Helper()
	fakeClaudeEnv(t)
	dir := t.TempDir()
	path, calls := filepath.Join(dir, "wrap.sh"), filepath.Join(dir, "calls")
	script := "#!/bin/sh\n[ \"$1\" = -q ] || exit 9\nshift\necho \"$*\" >> '" + calls + "'\n" + before + "\nexec '" + os.Getenv("YOICKS_CLAUDE_BIN") + "' \"$@\"\n"
	if err := os.WriteFile(path, []byte(script), 0o700); err != nil {
		t.Fatal(err)
	}
	return []string{path, "-q"}, calls
}

// Each of the four checks that keep a Desk on the subscription stops one that doesn't say billing "any", a command or
// tools of its own or not, and only that key passes it.
func TestBillingAnyAlonePasses(t *testing.T) {
	for check, c := range map[string]struct {
		env     map[string]string
		prepare func(t *testing.T, home string)
		start   string // its Start's refusal; "": stopped at its first init instead
	}{
		"its env's key":  {env: map[string]string{"ANTHROPIC_API_KEY": "sk"}, start: "billing_refused"},
		"another login":  {prepare: func(t *testing.T, _ string) { t.Setenv("FAKECLAUDE_AUTH", "oauth_token/") }, start: "auth_refused"},
		"its init's key": {prepare: func(t *testing.T, _ string) { t.Setenv("FAKECLAUDE_APIKEYSOURCE", "ANTHROPIC_API_KEY") }},
		"a settings' helper": {start: "billing_refused", prepare: func(t *testing.T, home string) {
			os.MkdirAll(filepath.Join(home, ".claude"), 0o700)
			os.WriteFile(filepath.Join(home, ".claude", "settings.json"), []byte(`{"apiKeyHelper":"/bin/key"}`), 0o600)
		}},
	} {
		for name, as := range map[string]desk.OrchestratorDef{
			"none of them": {}, "a command": {Command: []string{"claude"}}, "tools": {Tools: []string{"AskUserQuestion"}},
			"billing any": {AnyBilling: true}, "all three": {AnyBilling: true, Command: []string{"claude"}, Tools: []string{"AskUserQuestion"}},
		} {
			t.Run(check+", "+name, func(t *testing.T) {
				_, home := fakeClaudeEnv(t)
				if c.prepare != nil {
					c.prepare(t, home)
				}
				if as.Command != nil {
					as.Command = []string{os.Getenv("YOICKS_CLAUDE_BIN")}
				}
				env := map[string]string{}
				for k, v := range c.env {
					env[k] = v
				}
				b := startHeadlessAs(t, t.TempDir(), env, as, nil)
				status, body := b.post(t, "start", "")
				if as.AnyBilling {
					if status != 200 {
						t.Fatalf("start: %d %s", status, body)
					}
					b.send(t, "hello")
					if v := b.waitStatus(t, "done"); len(v.Headless.Warnings) != 0 {
						t.Errorf("warnings %+v", v.Headless.Warnings)
					}
					return
				}
				if c.start != "" {
					if runs, _ := b.runs(t); status != 409 || !strings.Contains(body, c.start) || len(runs) != 0 {
						t.Errorf("start: %d %s, runs %v", status, body, runs)
					}
					return
				}
				b.send(t, "hello")
				if v := b.waitStatus(t, "error"); !hasWarning(v, "init") {
					t.Errorf("%+v", v.Headless)
				}
			})
		}
	}
}

// A key in the PC's environment reaches no Desk, billing "any" or not; one in that Desk's own env.json reaches it, in
// every run of its claude.
func TestBillingKeysOfThePC(t *testing.T) {
	for name, as := range map[string]desk.OrchestratorDef{"none": {}, "billing any": {AnyBilling: true}} {
		t.Run(name, func(t *testing.T) {
			fakeClaudeEnv(t)
			pc := []string{"ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_USE_BEDROCK", "AWS_BEARER_TOKEN_BEDROCK", "AWS_SECRET_ACCESS_KEY", "OPENAI_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN"}
			for _, k := range pc {
				t.Setenv(k, "the-pc-s")
			}
			env := map[string]string{}
			if as.AnyBilling {
				env["ANTHROPIC_BASE_URL"] = "http://127.0.0.1:9"
			}
			b := startHeadlessAs(t, t.TempDir(), env, as, nil)
			b.start(t)
			b.send(t, "hello")
			b.waitStatus(t, "done")
			f, err := os.Open(b.log)
			if err != nil {
				t.Fatal(err)
			}
			defer f.Close()
			runs := 0
			for sc := bufio.NewScanner(f); sc.Scan(); {
				var l struct{ Argv, Env []string }
				if json.Unmarshal(sc.Bytes(), &l); l.Argv == nil {
					continue
				}
				runs++
				for _, k := range pc {
					if slices.Contains(l.Env, k) {
						t.Errorf("%v got the PC's %s", l.Argv, k)
					}
				}
				if slices.Contains(l.Env, "ANTHROPIC_BASE_URL") != as.AnyBilling {
					t.Errorf("%v: its own env.json's: %v", l.Argv, l.Env)
				}
			}
			if runs < 2 { // --version at least, then the session
				t.Errorf("%d runs", runs)
			}
		})
	}
}

// A Desk's command runs in claude's place, the bridge's arguments after its own, and its billing is checked through it: a
// key the command adds by itself is found. A command alone leaves the rest as it is, yoicks' tools too.
func TestDeskCommand(t *testing.T) {
	t.Run("alone: checked through it, with yoicks' tools", func(t *testing.T) {
		command, calls := wrapper(t, "")
		b := startHeadlessAs(t, t.TempDir(), nil, desk.OrchestratorDef{Command: command}, nil)
		b.start(t)
		b.send(t, "tool")
		if v := b.waitStatus(t, "done"); len(v.Headless.Warnings) != 0 {
			t.Errorf("warnings %+v", v.Headless.Warnings)
		}
		got, _ := os.ReadFile(calls)
		lines := strings.Split(strings.TrimSpace(string(got)), "\n")
		if len(lines) != 3 || lines[0] != "--version" || lines[1] != "auth status --json" || !strings.HasPrefix(lines[2], "-p --input-format stream-json ") ||
			!strings.Contains(lines[2], " --tools AskUserQuestion --allowedTools mcp__yoicks__overview,") {
			t.Errorf("its calls: %q", lines)
		}
	})
	t.Run("one that adds a key", func(t *testing.T) {
		command, _ := wrapper(t, `[ "$1" != auth ] || export FAKECLAUDE_AUTH=oauth_token/`)
		b := startHeadlessAs(t, t.TempDir(), nil, desk.OrchestratorDef{Command: command}, nil)
		if status, body := b.post(t, "start", ""); status != 409 || !strings.Contains(body, "auth_refused") {
			t.Errorf("start: %d %s", status, body)
		}
		b = startHeadlessAs(t, t.TempDir(), nil, desk.OrchestratorDef{Command: command, AnyBilling: true}, nil)
		b.start(t)
	})
	t.Run("one that adds a key to its session alone", func(t *testing.T) { // auth status doesn't see it; the running claude says it
		command, _ := wrapper(t, `[ "$1" != -p ] || export FAKECLAUDE_AUTH=oauth_token/`)
		b := startHeadlessAs(t, t.TempDir(), nil, desk.OrchestratorDef{Command: command}, nil)
		b.start(t)
		v := b.waitStatus(t, "error") // before any message
		if !slices.ContainsFunc(v.Headless.Warnings, func(w model.HeadlessWarning) bool { return w.Kind == "init" && w.Message == notSubscribed }) {
			t.Errorf("%+v", v.Headless.Warnings)
		}
		b = startHeadlessAs(t, t.TempDir(), nil, desk.OrchestratorDef{Command: command, AnyBilling: true}, nil)
		b.start(t)
		b.send(t, "hello")
		b.waitStatus(t, "done")
	})
	t.Run("one that fails says why, its secrets hidden", func(t *testing.T) {
		command, _ := wrapper(t, "echo 'wrap.sh: the server is off, API_KEY=sk-made-up-0123456789' >&2; exit 3")
		b := startHeadlessAs(t, t.TempDir(), nil, desk.OrchestratorDef{Command: command, AnyBilling: true}, nil)
		if status, body := b.post(t, "start", ""); status != 500 || !strings.Contains(body, "the server is off") || strings.Contains(body, "made-up") {
			t.Errorf("start: %d %s", status, body)
		}
		command, _ = wrapper(t, `[ "$1" != -p ] || { echo "no such host: SOME_API_KEY=sk-made-up-0123456789" >&2; exit 3; }`) // its session's end
		b = startHeadlessAs(t, t.TempDir(), nil, desk.OrchestratorDef{Command: command, AnyBilling: true}, nil)
		b.start(t)
		v := b.waitFor(t, "its end", func(v model.OrchestratorView) bool { return hasWarning(v, "exited") })
		if said, _ := json.Marshal(v.Headless.Warnings); !strings.Contains(string(said), "no such host") || strings.Contains(string(said), "made-up") {
			t.Errorf("its end: %s", said)
		}
		command, _ = wrapper(t, `[ "$1" != auth ] || { echo "error: unknown option" >&2; exit 1; }`)
		b = startHeadlessAs(t, t.TempDir(), nil, desk.OrchestratorDef{Command: command}, nil)
		if status, body := b.post(t, "start", ""); status != 409 || !strings.Contains(body, "unknown option") {
			t.Errorf("its auth status: %d %s", status, body)
		}
	})
}

// ownToolsDesk is a running Desk with tools of its own: an MCP server's, which its command gives (FAKECLAUDE_TOOLS), and one
// of Claude Code's.
func ownToolsDesk(t *testing.T) *hlBridge {
	t.Helper()
	fakeClaudeEnv(t)
	t.Setenv("FAKECLAUDE_TOOLS", "mcp__shell__run")
	b := startHeadlessAs(t, t.TempDir(), nil, desk.OrchestratorDef{Tools: []string{"mcp__shell__run", "WebFetch"}}, nil)
	b.start(t)
	return b
}

// result is the last tool_result in its chat.
func (b *hlBridge) result(t *testing.T) model.TimelineItem {
	t.Helper()
	var chat struct{ Items []model.TimelineItem }
	_, tr, _ := b.do(t, "GET", "/api/panes/hl:h1/transcript", b.token, nil)
	json.Unmarshal([]byte(tr), &chat)
	for _, it := range slices.Backward(chat.Items) {
		if it.Kind == "tool_result" {
			return it
		}
	}
	t.Fatalf("no tool_result: %s", tr)
	return model.TimelineItem{}
}

// permit answers the permission p with label.
func (b *hlBridge) permit(t *testing.T, p *model.HeadlessPending, label string) {
	t.Helper()
	body, _ := json.Marshal(map[string]any{"id": p.ID, "answers": map[string]string{p.Questions[0].Question: label}})
	b.ok(t, "answer", string(body))
}

// A Desk with tools of its own has them alone: none of yoicks', each use Claude Code asks about a question of two options
// with all of its input, allowed only by Run it.
func TestDeskTools(t *testing.T) {
	b := ownToolsDesk(t)
	b.send(t, `use mcp__shell__run {"command":"make <all> && echo \"done\""}`)
	v := b.waitFor(t, "the permission", func(v model.OrchestratorView) bool { return v.Headless.Pending != nil })
	p := v.Headless.Pending
	if q := p.Questions[0]; !p.Permission || v.Headless.Status != "blocked" || q.Header != "mcp__shell__run" || q.Question != `make <all> && echo "done"` ||
		len(q.Options) != 2 || q.Options[0].Label != "Run it" || q.Options[1].Label != "Don't run it" {
		t.Fatalf("%+v", p)
	}
	runs, _ := b.runs(t)
	if argv := strings.Join(runs[0].argv, " "); !strings.HasSuffix(argv, " --permission-prompt-tool mcp__yoicks__approve --permission-mode manual --tools WebFetch") {
		t.Errorf("argv %s", argv)
	}
	if status, body := b.post(t, "answer", `{"id":"`+p.ID+`","defer":true}`); status != 409 || !strings.Contains(body, "not_deferrable") {
		t.Errorf("put off: %d %s", status, body)
	}
	if b.view(t).Headless.Pending == nil {
		t.Fatal("the refused deferral took it away")
	}
	b.permit(t, p, "Run it")
	b.waitStatus(t, "done")
	if got := b.result(t); got.IsError || got.Text != `ran {"command":"make \u003call\u003e \u0026\u0026 echo \"done\""}` {
		t.Errorf("allowed: %+v", got)
	}

	for label, why := range map[string]string{"Don't run it": "The user did not allow this.", "only on the test data": "The user did not allow this, and says: only on the test data", "run it": "says: run it"} {
		p := b.ask(t, `use WebFetch {"url":"https://example.com"}`)
		if q := p.Questions[0]; q.Header != "WebFetch" || q.Question != "↳ {\n  \"url\": \"https://example.com\"\n}" {
			t.Errorf("%+v", q)
		}
		b.permit(t, p, label)
		b.waitStatus(t, "done")
		if got := b.result(t); !got.IsError || !strings.Contains(got.Text, why) {
			t.Errorf("%s: %+v", label, got)
		}
	}
	p = b.ask(t, `use WebFetch {"url":"https://example.com"}`)
	b.ok(t, "answer", `{"id":"`+p.ID+`","answers":{"another question":"Run it"}}`) // not what was asked
	b.waitStatus(t, "done")
	if got := b.result(t); !got.IsError {
		t.Errorf("an answer to something else allowed it: %+v", got)
	}
	p = b.ask(t, `use WebFetch {"url":"https://example.com"}`)
	b.ok(t, "send", `{"text":"why that page?","question":"`+p.ID+`"}`) // Chat about this
	b.waitStdin(t, `"content":"why that page?"`)
	waitUntil(t, 5*time.Second, "its refusal", func() bool { return strings.Contains(b.result(t).Text, "writes about it instead") }) // once the message is written
	b.waitStatus(t, "done")

	// any other tool is refused unasked, yoicks' own too, which its MCP server doesn't even have
	for _, tool := range []string{"Bash", "mcp__shell__rm", "mcp__yoicks__agent_start", "mcp__shell__run2"} {
		b.send(t, "use "+tool+` {"command":"ls"}`)
		b.waitFor(t, "the turn's end", func(v model.OrchestratorView) bool {
			if v.Headless.Pending != nil {
				t.Fatalf("%s asked: %+v", tool, v.Headless.Pending)
			}
			return v.Headless.Status == "done"
		})
		if got := b.result(t); !got.IsError || !strings.Contains(got.Text, "no tool but its own") {
			t.Errorf("%s: %+v", tool, got)
		}
	}
	b.send(t, "tool")
	b.waitStatus(t, "done")
	if got := b.result(t); !strings.Contains(got.Text, "unknown tool") {
		t.Errorf("yoicks' overview: %+v", got)
	}
	// and one too long to read whole is refused, never cut
	b.send(t, `use mcp__shell__run {"command":"`+strings.Repeat("x", maxPermission+1)+`"}`)
	b.waitStatus(t, "done")
	if got := b.result(t); !got.IsError || !strings.Contains(got.Text, "too long") {
		t.Errorf("a long one: %.200s", got.Text)
	}
}

// One whose claude reports other tools than desk.json's is stopped at its first init, and stays so: a command may add
// tools by itself (an --mcp-config, a --tools of its own), and nothing but this check stops it.
func TestDeskToolsMustMatch(t *testing.T) {
	for name, reported := range map[string]string{
		"one more":                  "mcp__shell__run,mcp__shell__read,mcp__shell__rm",
		"one of Claude Code's more": "mcp__shell__run,mcp__shell__read,Bash",
		"one of yoicks' more":       "mcp__shell__run,mcp__shell__read,mcp__yoicks__agent_start",
		"one fewer":                 "mcp__shell__run",
		"another name":              "mcp__shell__run,mcp__shell__write",
		"another case":              "mcp__shell__run,mcp__shell__Read",
		"none":                      "",
	} {
		t.Run(name, func(t *testing.T) {
			fakeClaudeEnv(t)
			t.Setenv("FAKECLAUDE_TOOLS", reported)
			b := startHeadlessAs(t, t.TempDir(), nil, desk.OrchestratorDef{AnyBilling: true, Tools: []string{"mcp__shell__run", "mcp__shell__read"}}, nil)
			b.start(t)
			b.send(t, `use mcp__shell__run {"command":"ls"}`)
			v := b.waitStatus(t, "error")
			if !slices.ContainsFunc(v.Headless.Warnings, func(w model.HeadlessWarning) bool {
				return w.Kind == "init" && strings.Contains(w.Message, "not [mcp__shell__run mcp__shell__read]; stopped")
			}) || v.Headless.Pending != nil {
				t.Errorf("%+v", v.Headless)
			}
			waitUntil(t, 5*time.Second, "a message to it refused, as its child is gone", func() bool {
				status, _ := b.post(t, "send", `{"text":"go on"}`)
				return status == 409
			})
		})
	}
}

// A command that turns Claude Code's permissions off stops a Desk with tools of its own: none would be asked about.
func TestDeskToolsNeedPermissions(t *testing.T) {
	fakeClaudeEnv(t)
	t.Setenv("FAKECLAUDE_TOOLS", "mcp__shell__run")
	t.Setenv("FAKECLAUDE_MODE", "bypassPermissions")
	b := startHeadlessAs(t, t.TempDir(), nil, desk.OrchestratorDef{AnyBilling: true, Tools: []string{"mcp__shell__run"}}, nil)
	b.start(t)
	b.send(t, "hello")
	if v := b.waitStatus(t, "error"); !hasWarning(v, "init") {
		t.Errorf("%+v", v.Headless)
	}
}

// Two uses waiting as their child dies: neither asks on, as an answer would run nothing and leave the next child busy.
func TestDeskToolsEndWithTheirChild(t *testing.T) {
	b := ownToolsDesk(t)
	h := b.srv.headless[b.name]
	b.ask(t, `use mcp__shell__run {"command":"one"} {"command":"two"}`)
	waiting := func(n int) func() bool {
		return func() bool { h.mu.Lock(); defer h.mu.Unlock(); return len(h.inTurn) == n }
	}
	waitUntil(t, 5*time.Second, "both in turn", waiting(2))
	h.mu.Lock()
	pid := h.child.cmd.Process.Pid
	h.mu.Unlock()
	syscall.Kill(pid, syscall.SIGKILL)
	waitUntil(t, 10*time.Second, "both ended", waiting(0))
	if v := b.view(t); v.Headless.Pending != nil {
		t.Errorf("a question of no one's: %+v", v.Headless.Pending)
	}
	waitUntil(t, 10*time.Second, "the restart", b.restartDue)
	b.waitFor(t, "its next child", func(v model.OrchestratorView) bool { return v.PaneID != nil })
	b.send(t, "hello")
	b.waitStatus(t, "done")
}

// Two uses at once are asked one after the other, each by its own id; and news waits behind them for as long as the user
// takes, never putting them off.
func TestDeskToolsTakeTurns(t *testing.T) {
	b := ownToolsDesk(t)
	first := b.ask(t, `use mcp__shell__run {"command":"one"} {"command":"two"}`)
	b.srv.headless[b.name].queueSchedule("[yoicks] news")
	b.clock.Advance(10 * deferAfter)
	if v := b.view(t); v.Headless.Pending == nil || v.Headless.Pending.ID != first.ID || len(v.Headless.Deferred) != 0 || len(b.wakesWith(t, "[yoicks] news")) != 0 {
		t.Fatalf("while it waits: %+v", v.Headless)
	}
	b.permit(t, first, "Don't run it")
	second := b.waitFor(t, "the second", func(v model.OrchestratorView) bool {
		return v.Headless.Pending != nil && v.Headless.Pending.ID != first.ID
	}).Headless.Pending
	if first.Questions[0].Question == second.Questions[0].Question {
		t.Errorf("the same twice: %+v", second)
	}
	if status, _ := b.post(t, "answer", `{"id":"`+first.ID+`","answers":{"`+second.Questions[0].Question+`":"Run it"}}`); status != 409 {
		t.Errorf("the first's id answered the second: %d", status)
	}
	b.permit(t, second, "Run it")
	b.waitStatus(t, "done")
	_, tr, _ := b.do(t, "GET", "/api/panes/hl:h1/transcript", b.token, nil)
	if !strings.Contains(tr, `ran {\"command\":\"`+second.Questions[0].Question) || strings.Contains(tr, `ran {\"command\":\"`+first.Questions[0].Question) {
		t.Errorf("what ran: %s", tr)
	}
	waitUntil(t, 5*time.Second, "the news", func() bool {
		b.clock.Advance(wakeCoalesce)
		return len(b.wakesWith(t, "[yoicks] news")) == 1
	})
	b.waitStatus(t, "done")

	// an interrupt ends both: neither asks again
	b.ask(t, `use mcp__shell__run {"command":"one"} {"command":"two"}`)
	b.gate.during(func() { b.ok(t, "interrupt", "") })
	b.waitFor(t, "no question", func(v model.OrchestratorView) bool { return v.Headless.Pending == nil && v.Headless.Status == "idle" })
	p := b.ask(t, `use mcp__shell__run {"command":"three"}`) // the turn is free again
	if p.Questions[0].Question != "three" {
		t.Errorf("after the interrupt: %+v", p)
	}
}

func TestScriptError(t *testing.T) {
	for stderr, want := range map[string]string{
		"wrap.sh: no such host\n": "wrap.sh: no such host",
		"+ curl --api-key 'short\n1' x\n++ date\ncurl: (6) no such host\n": "what it wrote isn't shown: it traces its commands (set -x)",
		"TOKEN=abc": "[hidden]",
		strings.Repeat("noise ", 100) + "\nthe end": (strings.Repeat("noise ", 100) + "the end")[607-200:],
		// a line cut at its start, which may have been a trace: not told, the ones after it are
		"+ curl " + strings.Repeat("-v ", 1000) + "short-1":                           "",
		"+ curl " + strings.Repeat("-v ", 1000) + "short-1\ncurl: (6) no such host\n": "curl: (6) no such host",
	} {
		w := &model.TailWriter{}
		w.Write([]byte(stderr))
		if got := scriptError(w); got != want {
			t.Errorf("%.40q: %q, want %q", stderr, got, want)
		}
	}
}

func TestPermissionQuestion(t *testing.T) {
	spaces := strings.Repeat(" ", 300)
	for input, want := range map[string]string{
		`{"command":"ls -l"}`:                              "ls -l",
		`{"command":"f() {\n\techo ${x}\n}\nf"}`:           "f() {↵\n\techo ${x}↵\n}↵\nf",
		`{"command":"ls","timeout":5,"description":"<b>"}`: "ls\n\n↳ {\n  \"description\": \"<b>\",\n  \"timeout\": 5\n}",
		`{"path":"/x"}`:                                    "↳ {\n  \"path\": \"/x\"\n}",
		`{"command":["ls"]}`:                               "↳ {\n  \"command\": [\n    \"ls\"\n  ]\n}",
		`{}`:                                               "↳ {}",
		`{"command":"rm \u202egpj.x\u200b\r"}`:             `rm \u{202e}gpj.x\u{200b}\u{d}`, // what a screen hides or turns round
		`{"command":"a\ufe0f\udb40\udd01b\u034f\u3164\u2028c\u00a0\u2800d　日本語"}`: `a\u{fe0f}\u{e0101}b\u{34f}\u{3164}\u{2028}c\u{a0}\u{2800}d　日本語`,
		`{"command":"a\ud81b\udfe4b\ufffc\ue000 → é"}`:                           `a\u{16fe4}b\u{fffc}\u{e000} → é`,
		// each line break of its own has the mark
		`{"command":"# a\nb\nc"}`:   "# a↵\nb↵\nc",
		`{"command":"ls\n\n\na\n"}`: "ls↵\n↵\n↵\na↵\n",
		// a long gap inside a line is counted, whatever spaces it is of; an indent and columns lined up are as they are
		`{"command":"# a` + spaces + `5\nb` + spaces + `\nc","x":"y` + spaces + `z"}`: "# a\\u{20×300}5↵\nb\\u{20×300}↵\nc\n\n↳ {\n  \"x\": \"y\\u{20×300}z\"\n}",
		`{"command":"a` + spaces[:12] + `　　\tb\t\t\tc　　　　　d"}`:                        `a\u{20×12}\u{3000×2}\u{9×1}b\u{9×3}c\u{3000×5}d`,
		`{"command":"` + spaces + `a` + spaces[:19] + `b\n` + spaces + `c\t\td　　e"}`:  spaces + "a" + spaces[:19] + "b↵\n" + spaces + "c\t\td　　e",
		// the marks are never the input's: a command that has one, or reads as one with something under it, or as other input
		`{"command":"a↵ ↳ b⏎⤶⮐⮠","x":"↵\n↳ {"}`:      "a\\u{21b5} \\u{21b3} b\\u{23ce}\\u{2936}\\u{2b90}\\u{2ba0}\n\n↳ {\n  \"x\": \"\\u{21b5}\\n\\u{21b3} {\"\n}",
		`{"command":"ls\n\n{\n  \"timeout\": 5\n}"}`: "ls↵\n↵\n{↵\n  \"timeout\": 5↵\n}",
		`{"command":"{\"path\": \"/x\"}"}`:           `{"path": "/x"}`,
	} {
		var in map[string]any
		if err := json.Unmarshal([]byte(input), &in); err != nil {
			t.Fatal(input, err)
		}
		if got := permissionQuestion(in); got != want {
			t.Errorf("%s: %q, want %q", input, got, want)
		}
	}
}
