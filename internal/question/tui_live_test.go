//go:build claudelive

package question

// TestClaudeTUI answers a worker's question as the bridge does, on the REAL claude's TUI: Claude Code in a private
// tmux (as herdr runs a worker), on the fake API (tools/fakeapi on loopback, a made-up claude.ai login in a temp
// HOME: no account, no quota). The fake model asks its AskUserQuestion (a multiSelect, then a single-select); the
// test finds it in the session's transcript (Open, as GET …/question does), types the answer with Drive over tmux
// (capture-pane -e for herdr's ANSI read, send-keys and a bracketed paste for its send_text and send_input), and
// checks that the transcript's tool_result holds the answers and that they reached the model.
// scripts/claude-matrix.sh runs it beside internal/app's TestClaudeLive, on any version:
//
//	go test -tags claudelive -count=1 -run TestClaudeTUI -v ./internal/question   # claude and tmux in PATH
//
// It prints `PASS|FAIL <item> <detail>` lines, and with CLAUDE_LIVE_OUT set writes {version, ok, failed} there.

import (
	"bufio"
	"bytes"
	"encoding/json"
	"fmt"
	"maps"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/y011d4/herdr-yoicks/internal/model"
	"github.com/y011d4/herdr-yoicks/internal/transcript"
	"github.com/y011d4/herdr-yoicks/tools/fakeapi"
)

type realClock struct{}

func (realClock) Now() time.Time                         { return time.Now() }
func (realClock) After(d time.Duration) <-chan time.Time { return time.After(d) }

func TestClaudeTUI(t *testing.T) {
	failed, version := []string{}, ""
	defer func() {
		if t.Failed() && len(failed) == 0 {
			failed = append(failed, "incomplete")
		}
		if out := os.Getenv("CLAUDE_LIVE_OUT"); out != "" {
			data, _ := json.Marshal(map[string]any{"version": version, "ok": len(failed) == 0, "failed": failed})
			os.WriteFile(out, data, 0o600)
		}
	}()
	item := func(name string, ok bool, detail string, a ...any) bool {
		verdict := "PASS"
		if !ok {
			verdict, failed = "FAIL", append(failed, name)
			t.Errorf("%s: "+detail, append([]any{name}, a...)...)
		}
		fmt.Printf("%s %s %s\n", verdict, name, fmt.Sprintf(detail, a...))
		return ok
	}
	poll := func(timeout time.Duration, ok func() bool) bool {
		for end := time.Now().Add(timeout); !ok(); time.Sleep(100 * time.Millisecond) {
			if time.Now().After(end) {
				return false
			}
		}
		return true
	}
	claude, err := exec.LookPath("claude")
	if err != nil {
		t.Fatal(err)
	}
	tmux, err := exec.LookPath("tmux")
	if err != nil {
		t.Fatal(err)
	}

	var apiLog bytes.Buffer // written under api's lock; read once its server is closed
	api := fakeapi.New(&apiLog)
	srv := httptest.NewServer(api) // 127.0.0.1
	t.Cleanup(func() {
		srv.Close()
		t.Logf("the fake API's requests:\n%s", apiLog.String())
	})
	home, proj := t.TempDir(), t.TempDir()
	cfg := filepath.Join(home, ".claude")
	// onboarding done and the project trusted, so the TUI opens on its prompt
	state, _ := json.Marshal(map[string]any{"hasCompletedOnboarding": true, "theme": "dark", "numStartups": 5,
		"projects": map[string]any{proj: map[string]any{"hasTrustDialogAccepted": true, "hasCompletedProjectOnboarding": true}}})
	if err := os.Mkdir(cfg, 0o700); err != nil {
		t.Fatal(err)
	}
	for name, data := range map[string][]byte{".credentials.json": []byte(fakeapi.Credentials), ".claude.json": state} {
		if err := os.WriteFile(filepath.Join(cfg, name), data, 0o600); err != nil {
			t.Fatal(err)
		}
	}
	env := []string{"HOME=" + home, "PATH=" + os.Getenv("PATH"), "USER=test", "LANG=C.UTF-8", "TERM=xterm-256color",
		"CLAUDE_CONFIG_DIR=" + cfg, "ANTHROPIC_BASE_URL=" + srv.URL, "DISABLE_AUTOUPDATER=1", "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1"}
	cmd := exec.Command(claude, "--version")
	cmd.Env = env
	out, err := cmd.Output()
	version, _, _ = strings.Cut(strings.TrimSpace(string(out)), " ")
	if !item("version", err == nil && version != "", "claude --version: %q %v", out, err) {
		return
	}

	sock := filepath.Join(t.TempDir(), "tmux")
	tm := func(args ...string) (string, error) {
		out, err := exec.Command(tmux, append([]string{"-S", sock, "-f", "/dev/null"}, args...)...).Output()
		return string(out), err
	}
	// --permission-mode default: a Max login starts in auto mode otherwise (2.1.332+), as a worker launched without one does
	if _, err := tm(append([]string{"new-session", "-d", "-s", "tui", "-x", "120", "-y", "40", "-c", proj, "env", "-i"},
		append(env, claude, "--permission-mode", "default")...)...); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { tm("kill-server") })
	screen := ""
	read := func() (string, error) { s, err := tm("capture-pane", "-p", "-e", "-t", "tui"); return s, err }
	shows := func(text string) func() bool {
		return func() bool {
			s, _ := tm("capture-pane", "-p", "-t", "tui")
			screen = s
			return strings.Contains(s, text)
		}
	}
	send := func(k Key) error {
		var err error
		switch k {
		case keyUp, keyDown, keyLeft, keyRight, keyEnter: // by name: a raw ESC alone could read as Escape
			_, err = tm("send-keys", "-t", "tui", map[Key]string{keyUp: "Up", keyDown: "Down", keyLeft: "Left", keyRight: "Right", keyEnter: "Enter"}[k])
		default:
			if k.Paste != "" {
				if _, err = tm("set-buffer", "-b", "answer", "--", k.Paste); err == nil {
					_, err = tm("paste-buffer", "-p", "-d", "-b", "answer", "-t", "tui")
				}
			} else {
				_, err = tm("send-keys", "-t", "tui", "-l", "--", k.Raw)
			}
		}
		return err
	}
	defer func() {
		if t.Failed() {
			s, _ := tm("capture-pane", "-p", "-t", "tui")
			t.Logf("the screen at the end:\n%s", s)
		}
	}()

	// the prompt: typed once the TUI is up, sent once it shows
	const prompt = "Use AskUserQuestion to ask me two questions"
	started := poll(30*time.Second, shows("Claude Code v")) && poll(10*time.Second, func() bool {
		tm("send-keys", "-t", "tui", "-l", "--", prompt)
		return poll(time.Second, shows(prompt))
	})
	if !item("start", started, "the TUI took the prompt") {
		return
	}
	tm("send-keys", "-t", "tui", "Enter")

	// the question, as the answer route finds it: the transcript's open AskUserQuestion
	lines := func() (out []string) {
		files, _ := filepath.Glob(filepath.Join(cfg, "projects", "*", "*.jsonl"))
		for _, f := range files {
			data, _ := os.ReadFile(f)
			for sc := bufio.NewScanner(bytes.NewReader(data)); sc.Scan(); {
				out = append(out, sc.Text())
			}
		}
		return out
	}
	var q *model.TimelineItem
	asked := poll(30*time.Second, func() bool {
		var items []model.TimelineItem
		for _, l := range lines() {
			items = append(items, transcript.NormalizeLine(l)...)
		}
		q = Open(items)
		return q != nil
	})
	if !item("ask_in_transcript", asked && len(q.Ask) == 2, "the open AskUserQuestion in the transcript: %v", asked) {
		return
	}
	qs := q.Ask

	// its dialog, read as the bridge reads it
	drawn := poll(15*time.Second, shows(qs[0].Question))
	time.Sleep(300 * time.Millisecond) // drawn whole
	ansi, _ := read()
	s := parseAsk(ansi)
	t.Logf("the dialog:\n%s", screen)
	item("dialog_read", drawn && s != nil && s.shows(qs[0]), "the dialog on screen read as %q's (drawn: %v, parsed: %v)", qs[0].Header, drawn, s != nil)

	// the answer, typed by Drive: two picks on the multiSelect, a text for the other
	as := []Answer{{Pick: []string{"apple", "cherry"}}, {Text: "medium"}}
	if err := CheckAnswers(qs, as); err != nil {
		t.Fatal(err)
	}
	keys, step, err := Drive(realClock{}, read, send, qs, as, false)
	if !item("answered", err == nil, "Drive: %d keys, at question %d, %v", keys, step, err) {
		return
	}

	want := map[string]string{qs[0].Question: "apple, cherry", qs[1].Question: "medium"}
	var got map[string]string
	inTranscript := poll(15*time.Second, func() bool {
		for _, l := range lines() {
			var line struct {
				ToolUseResult struct {
					Answers map[string]string `json:"answers"`
				} `json:"toolUseResult"`
			}
			if json.Unmarshal([]byte(l), &line) == nil && line.ToolUseResult.Answers != nil {
				got = line.ToolUseResult.Answers
				return true
			}
		}
		return false
	})
	item("answers_in_transcript", inTranscript && maps.Equal(got, want), "the tool_result's answers: %q", got)
	reached := poll(15*time.Second, func() bool {
		mains := api.Mains()
		return len(mains) > 0 && bytes.Contains(mains[len(mains)-1], []byte("apple, cherry")) && bytes.Contains(mains[len(mains)-1], []byte("medium"))
	})
	item("answers_reached_model", reached, "the answers in the model's next request")
}
