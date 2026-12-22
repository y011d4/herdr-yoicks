package question

import (
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

const hint = "Enter to select · ↑/↓ to navigate · Esc to cancel"

func lines(l ...string) string { return strings.Join(l, "\n") }

// The identity names the prompt the screen shows now: its question too, never the cursor, the status bar or an older
// prompt above it.
func TestPromptIdentity(t *testing.T) {
	deploy := lines("● Deploy the app to PRODUCTION now?", "", "❯ 1. Yes", "  2. No", hint, "  [OMC] 17:20 (0h39m)")
	keep := lines("● Keep going?", "❯ 1. Yes", "  2. No")
	choose := lines("● Choose an action", "❯ 1. Commit", "  2. Amend", hint, "⏵⏵ auto mode on (shift+tab to cycle) · ← for agents")
	old := lines("● Old question already answered?", "❯ 1. Yes", "  2. No", hint, "")
	for _, c := range []struct {
		name, a, b string
		same       bool
	}{
		{"another question, the same options", deploy, strings.Replace(deploy, "Deploy the app to", "Delete the database on", 1), false},
		{"the cursor moved, the status bar ticked", deploy, strings.NewReplacer("❯ 1. Yes", "  1. Yes", "  2. No", "❯ 2. No", "17:20 (0h39m)", "17:25 (0h44m)").Replace(deploy), true},
		{"lines under the hint", deploy, deploy + "\nfresh status line churn\nmore churn", true},
		{"a ❯-only menu (no hint): its status bar", keep + "\n  [OMC] 17:20 (0h39m) ctx 12%", keep + "\n  [OMC] 17:26 (0h45m) ctx 34%", true},
		{"the composer's shift+tab line isn't a hint", choose + "\n[OMC] 0h39m", choose + "\n[OMC] 9h99m", true},
		{"the bottom-most prompt under an older one", old + "\n" + lines("● Ship release X now?", "❯ 1. Yes", "  2. No", hint),
			old + "\n" + lines("● Wipe caches now?", "❯ 1. Yes", "  2. No", hint), false},
	} {
		if same := PromptIdentity(c.a) == PromptIdentity(c.b); same != c.same {
			t.Errorf("%s: same %v\n%q\n%q", c.name, same, PromptIdentity(c.a), PromptIdentity(c.b))
		}
	}
	for screen, want := range map[string]string{deploy: "Deploy the app to PRODUCTION now?", keep: "Keep going?"} {
		if id := PromptIdentity(screen); !strings.Contains(id, want) {
			t.Errorf("%q hasn't its question %q", id, want)
		}
	}
	if id := PromptIdentity(choose); strings.Contains(id, "shift+tab") {
		t.Errorf("%q has the composer's line", id)
	}
}

// testdata/vectors/prompt.json is web/src/questions/prompt.ts's answers (tools/vectors/prompt.ts writes it): the bridge
// gates an answer's identity on ParsePrompt, so the two must agree, and the identity must be the client's byte for byte.
func TestPromptMatchesTheWebCopy(t *testing.T) {
	b, err := os.ReadFile(filepath.Join("..", "..", "testdata", "vectors", "prompt.json"))
	if err != nil {
		t.Fatal(err)
	}
	var vectors []struct {
		Name  string        `json:"name"`
		Input string        `json:"input"`
		Want  *ParsedPrompt `json:"want"`
		ID    string        `json:"id"`
	}
	if err := json.Unmarshal(b, &vectors); err != nil || len(vectors) == 0 {
		t.Fatalf("no vectors: %v", err)
	}
	for _, v := range vectors {
		if got := PromptIdentity(v.Input); got != v.ID {
			t.Errorf("%s: identity %q, the client's %q", v.Name, got, v.ID)
		}
		got := ParsePrompt(v.Input)
		for _, p := range []*ParsedPrompt{got, v.Want} { // labels are the web's display text (it joins wrapped ones)
			for i := 0; p != nil && i < len(p.Options); i++ {
				p.Options[i].Label = ""
			}
		}
		if !reflect.DeepEqual(got, v.Want) {
			g, _ := json.Marshal(got)
			w, _ := json.Marshal(v.Want)
			t.Errorf("%s: got %s, want %s", v.Name, g, w)
		}
	}
}

// None of the vectors has a question in a box (web/test/prompt.test.ts's first screen has).
func TestParsePrompt(t *testing.T) {
	boxed := lines("────────────────────────────", " ☐ Fruit", "Which fruit would you like to pick?", "",
		"❯ 1. apple", "     Pick an apple.", "  2. banana", "     Pick a banana.", "  3. cherry", hint, "  [OMC] status 0h39m")
	stale := lines("❯ 1. Yes", "  2. No", "", " ──────── ", " ☐ Confirm", "   Type a reason:", hint)
	for _, c := range []struct {
		name, screen string
		want         *ParsedPrompt
	}{
		{"a boxed question", boxed, &ParsedPrompt{Question: new("Which fruit would you like to pick?"),
			Options: []PromptOption{{"1", "apple"}, {"2", "banana"}, {"3", "cherry"}}, Selected: 1}},
		{"a menu above another prompt", stale, nil},
	} {
		if got := ParsePrompt(c.screen); !reflect.DeepEqual(got, c.want) {
			t.Errorf("%s: got %+v", c.name, got)
		}
	}
}

// Claude Code 2.1.332's permission dialogs (testdata/ask-dialog/permission*.txt: the shapes as captured, made-up
// content). Above a dialog's top rule is the conversation, which moves on its own while the dialog waits (the ● of a
// running MCP call or subagent tool blinks), so the identity is the dialog's alone; and a dialog however tall (a long
// command wraps over many lines) has its question.
func TestPermissionDialogs(t *testing.T) {
	names, _ := filepath.Glob(filepath.Join("..", "..", "testdata", "ask-dialog", "permission*.txt"))
	if len(names) < 7 {
		t.Fatalf("%d screens", len(names))
	}
	for _, name := range names {
		screen := dialog(t, filepath.Base(name))
		if p := ParsePrompt(screen); p == nil || p.Question == nil || !strings.Contains(*p.Question, "Do you want") {
			t.Errorf("%s: got %+v", name, p)
			continue
		}
		top := strings.Index(screen, "────")
		above, box := screen[:top], screen[top:]
		if a, b := PromptIdentity(screen), PromptIdentity(strings.ReplaceAll(above, "●", " ")+"● Some more output\n\n"+box); a != b {
			t.Errorf("%s: the conversation above moved it:\n%s\n---\n%s", name, a, b)
		}
		if PromptIdentity(screen) == PromptIdentity(above+strings.Replace(box, " Do you want", " Do you still want", 1)) {
			t.Errorf("%s: a change in the dialog left it as it was", name)
		}
	}
}

// While an unattended session waits on a dialog, Claude Code counts down to the request's auto-block inside it, a new
// text each second ("in 1:54", "in about 2 minutes" with reduced motion), which a narrow pane wraps at another word as
// the time gets shorter (testdata/ask-dialog/permission-countdown.txt, as drawn, made-up content). The identity holds
// through it, or every answer 409s; anything else in the dialog still changes it.
func TestPromptIdentityIgnoresTheCountdown(t *testing.T) {
	screen := dialog(t, "permission-countdown.txt")
	id := PromptIdentity(screen)
	if !strings.Contains(id, "Dangerous rm operation") {
		t.Fatalf("%q", id)
	}
	if got := PromptIdentity(strings.Replace(screen, "in 1:54,", "in 1:53,", 1)); got != id {
		t.Errorf("a second on:\n%s\n---\n%s", id, got)
	}
	for _, c := range [][2]string{{"rm -rf /tmp/made-up/build-output\n", "rm -rf /tmp/made-up/other\n"},
		{"Dangerous rm", "Dangerous mv"}, {"block this request in 1:54", "allow this request in 1:54"}} {
		if PromptIdentity(strings.Replace(screen, c[0], c[1], 1)) == id {
			t.Errorf("%q → %q left it as it was", c[0], c[1])
		}
	}
	// its words above it, in a command, aren't the countdown's start: what is between still counts
	grep := strings.ReplaceAll(screen, "rm -rf /tmp/made-up/build-output", `grep -rn "⚠ Claude Code will automatically block" /tmp/made-up`)
	if PromptIdentity(strings.Replace(grep, "/tmp/made-up\n", "/tmp/other\n", 1)) == PromptIdentity(grep) {
		t.Error("a command quoting the countdown's words changed, its identity didn't")
	}
	narrow := func(countdown ...string) string {
		return lines(append(append([]string{strings.Repeat("─", 64), " Bash command", " rm -rf /tmp/made-up/build-output",
			" Dangerous rm operation on /tmp/made-up/build-output"}, countdown...),
			"", "", " Do you want to proceed?", " ❯ 1. Yes", "   2. No", "", " Esc to cancel · Tab to amend")...)
	}
	const head = " ⚠ Claude Code will automatically block this request in "
	ten := narrow(head+"10:00,", " to avoid holding up an unattended session")
	for _, other := range []string{
		narrow(head+"9:59, to", " avoid holding up an unattended session"),
		narrow(head+"about 2", " minutes, to avoid holding up an unattended session"),
		narrow(head+"about 45", " seconds, to avoid holding up an unattended session"),
	} {
		if PromptIdentity(other) != PromptIdentity(ten) {
			t.Errorf("wrapped elsewhere:\n%s\n---\n%s", PromptIdentity(ten), PromptIdentity(other))
		}
	}
	if PromptIdentity(strings.Replace(ten, "build-output\n", "other\n", 1)) == PromptIdentity(ten) {
		t.Error("a narrow dialog's command changed, its identity didn't")
	}
}

// A line in a box's content that looks like an edge (a rule in a diff's line or a command's, a command's line starting
// with ✓, a command's line that is a rule ending in │) is no box top: the top is a rule on a line of its own, or a
// title line as drawn, not after a │. Else two prompts that differ above that line would share an identity, and an
// answer meant for one could press into the other.
func TestPromptIdentityTakesEdgesInTheContentForContent(t *testing.T) {
	const tall = "base-1 /home/me/.cache/made-up/base-2 /home/me/.cache/made-up\n"
	for _, c := range []struct{ file, after, line, changed, to string }{
		{"permission-edit.txt", " 2 -beta\n", " 3 +// ──────── made-up section ────────\n", " 1  alpha\n", " 1  alpha-changed\n"},
		{"permission-tall.txt", tall, " │ echo \"────────────────\"\n", "Remove stale", "Remove other"},
		{"permission-tall.txt", tall, " │ ✓ made-up line of a heredoc\n", "Remove stale", "Remove other"},
		{"permission-tall.txt", tall, " │ ──────────────── │\n", "Remove stale", "Remove other"},
	} {
		one := strings.Replace(dialog(t, c.file), c.after, c.after+c.line, 1)
		if !strings.Contains(one, c.line) {
			t.Fatalf("%q: not inserted", c.line)
		}
		if PromptIdentity(one) == PromptIdentity(strings.Replace(one, c.changed, c.to, 1)) {
			t.Errorf("%q: identities are equal", c.line)
		}
		if p := ParsePrompt(one); p == nil || p.Question == nil || !strings.Contains(*p.Question, strings.TrimSpace(c.changed)) {
			t.Errorf("%q: got %+v", c.line, p)
		}
	}
}
