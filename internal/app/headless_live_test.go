//go:build claudelive

package app

// TestClaudeLive runs the REAL claude (haiku, the personal account: no CLAUDE_CONFIG_DIR)
// through the bridge's headless runner, with fakeherdr as herdr and throwaway state and
// orchestrator dirs, and checks what headless mode depends on (plan §8): one session, one
// resume, about six short turns. Never in the production binary (the claudelive tag); run by
// hand or by scripts/claude-canary.sh:
//
//	go test -tags claudelive -count=1 -run TestClaudeLive -v ./internal/app
//
// It prints one `PASS|FAIL <item> <detail>` line per item, and with CLAUDE_LIVE_OUT set
// writes {version, ok, failed: [items]} there. At the end it removes its own
// ~/.claude/projects/<slug>/ (its temp dir's slug, checked) and nothing else.
//
// With CLAUDE_LIVE_API=fake it runs the same claude on no account: tools/fakeapi on loopback
// answers as the model (ANTHROPIC_BASE_URL, through the test-only extraEnv), the login a
// made-up claude.ai credentials file in a temp HOME, so the billing checks pass as they do in
// production, untouched. Offline and free: scripts/claude-matrix.sh runs it on any version.

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"image"
	"image/png"
	"maps"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/y011d4/herdr-yoicks/internal/account"
	"github.com/y011d4/herdr-yoicks/internal/desk"
	"github.com/y011d4/herdr-yoicks/internal/model"
	"github.com/y011d4/herdr-yoicks/internal/transcript"
	"github.com/y011d4/herdr-yoicks/tools/fakeapi"
	"github.com/y011d4/herdr-yoicks/tools/fakeherdr"
)

// liveRules is its Desk's rules.md: rules_loaded looks for its mark in what the fake API is sent.
const liveRules, liveRulesMark = "These are the rules of TestClaudeLive's Desk (RULES-MARK-4417).\n", "RULES-MARK-4417"

// liveGet is v[k] for a JSON object v (nil otherwise).
func liveGet(v any, k string) any { m, _ := v.(map[string]any); return m[k] }

func TestClaudeLive(t *testing.T) {
	t.Setenv("YOICKS_CLAUDE_BIN", "")
	t.Setenv("CLAUDE_CONFIG_DIR", "")
	var api *fakeapi.Server
	var apiLog bytes.Buffer // written under api's lock; read once its server is closed
	var env []string
	if fake := os.Getenv("CLAUDE_LIVE_API"); fake == "fake" {
		api = fakeapi.New(&apiLog)
		srv := httptest.NewServer(api) // 127.0.0.1
		home := t.TempDir()
		if err := os.Mkdir(filepath.Join(home, ".claude"), 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(home, ".claude", ".credentials.json"), []byte(fakeapi.Credentials), 0o600); err != nil {
			t.Fatal(err)
		}
		t.Setenv("HOME", home)
		env = []string{"ANTHROPIC_BASE_URL=" + srv.URL, "DISABLE_AUTOUPDATER=1", "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1"}
		t.Cleanup(func() { // after the bridge's own (registered later): its child is gone
			srv.Close()
			t.Logf("the fake API's requests:\n%s", apiLog.String())
		})
	} else if fake != "" {
		t.Fatalf("CLAUDE_LIVE_API=%q: only fake (or unset, the real account)", fake)
	}
	var mu sync.Mutex
	var lines []map[string]any
	unparsed := 0                // stdout lines that aren't a JSON object
	reached := map[string]bool{} // overview tool_use id → its call reached the bridge with that id
	var revoke bool              // item 11: revoke the bearer at the next turn's init
	var h *headlessRunner
	hook := func(line []byte) { // in the reader, before the bridge reads the line
		var ev map[string]any
		mu.Lock()
		defer mu.Unlock()
		if json.Unmarshal(line, &ev) != nil || ev == nil {
			unparsed++
			return
		}
		lines = append(lines, ev)
		if ev["type"] == "system" && ev["subtype"] == "init" && revoke {
			revoke = false
			h.mu.Lock()
			h.mcpBearer = "revoked" // the next call gets a 401: it fails before reaching the bridge
			h.mu.Unlock()
		}
		if ev["type"] == "user" {
			content, _ := liveGet(ev["message"], "content").([]any)
			for _, b := range content {
				if id, _ := liveGet(b, "tool_use_id").(string); id != "" {
					h.mu.Lock()
					reached[id] = h.served[id]
					h.mu.Unlock()
				}
			}
		}
	}
	def := desk.OrchestratorDef{Name: "live", Label: "Live"}.In(t.TempDir())
	dir := def.Dir
	tb := startBridge(t, desk.Config{StateDir: t.TempDir(), Orchestrators: []desk.OrchestratorDef{def}}, nil, func(s *server) {
		h = s.headless["live"]
		h.extraArgs, h.extraEnv, h.lineHook = []string{"--model", "haiku"}, env, hook
		h.rules = liveRules
	})
	b := &hlBridge{testBridge: tb, name: "live"} // the real claude, on the real clock
	failed := []string{}
	version, completed := "", false
	defer func() { // however it ends: its child stopped, its verdict written, its transcripts removed
		b.srv.shutdownHeadless()
		if !completed {
			failed = append(failed, "incomplete")
		}
		if out := os.Getenv("CLAUDE_LIVE_OUT"); out != "" {
			data, _ := json.Marshal(map[string]any{"version": version, "ok": len(failed) == 0, "failed": failed})
			os.WriteFile(out, data, 0o600)
		}
		// its own transcripts only: the dir must be its temp dir's slug
		files, _ := filepath.Glob(filepath.Join(account.Home(), ".claude", "projects", "*", h.session()+".jsonl"))
		for _, file := range files {
			project := filepath.Dir(file)
			if slug := strings.NewReplacer("/", "-", ".", "-", "_", "-").Replace(dir); filepath.Base(project) == slug && strings.Contains(slug, "TestClaudeLive") {
				os.RemoveAll(project)
			} else {
				t.Errorf("left %s: not the slug of %s", project, dir)
			}
		}
	}()
	item := func(name string, ok bool, detail string, a ...any) {
		verdict := "PASS"
		if !ok {
			verdict, failed = "FAIL", append(failed, name)
			t.Errorf("%s: "+detail, append([]any{name}, a...)...)
		}
		fmt.Printf("%s %s %s\n", verdict, name, fmt.Sprintf(detail, a...))
	}
	// one deadline for every step, well inside go test's default 10 min and the canary's 15: past
	// it no step starts, and the deferred verdict and cleanup still get their time
	deadline := time.Now().Add(8 * time.Minute)
	poll := func(timeout time.Duration, ok func() bool) bool {
		end := time.Now().Add(timeout)
		if end.After(deadline) {
			end = deadline
		}
		for ; !ok(); time.Sleep(200 * time.Millisecond) {
			if time.Now().After(end) {
				return false
			}
		}
		return true
	}
	late := func(step string) bool {
		if time.Now().Before(deadline) {
			return false
		}
		item("deadline", false, "out of time before %s", step)
		return true
	}
	status := func() string {
		if v := b.view(t); v.Headless != nil {
			return v.Headless.Status
		}
		return ""
	}
	count := func(match func(ev map[string]any) bool) (n int) {
		mu.Lock()
		defer mu.Unlock()
		for _, ev := range lines {
			if match(ev) {
				n++
			}
		}
		return n
	}
	isInit := func(ev map[string]any) bool { return ev["type"] == "system" && ev["subtype"] == "init" }
	isResult := func(ev map[string]any) bool { return ev["type"] == "result" }
	// turn sends text and waits for its result (and anything queued after it) to end the turn
	turn := func(text string, timeout time.Duration) bool {
		results := count(isResult)
		if code, body := b.post(t, "send", fmt.Sprintf(`{"text":%q}`, text)); code != 200 {
			t.Logf("send: %d %s", code, body)
			return false
		}
		return poll(timeout, func() bool { return count(isResult) > results && status() != "working" && status() != "blocked" })
	}
	resultsWith := func(word string) int { // results whose text has word
		return count(func(ev map[string]any) bool {
			r, _ := ev["result"].(string)
			return isResult(ev) && strings.Contains(strings.ToLower(r), strings.ToLower(word))
		})
	}
	resultWith := func(word string) bool { return resultsWith(word) > 0 }

	// the version first: a start that fails still names the claude it checked (the canary's gate)
	vctx, vcancel := context.WithTimeout(context.Background(), 15*time.Second) // as the bridge's own check: a hung claude can't eat the deadline
	defer vcancel()
	vcmd := exec.CommandContext(vctx, claudeBin(), "--version")
	vcmd.WaitDelay = time.Second // a descendant holding the pipe can't keep Output waiting past the cancel
	if out, err := vcmd.Output(); err == nil {
		version, _, _ = strings.Cut(strings.TrimSpace(string(out)), " ")
	}
	if code, body := b.post(t, "start", ""); code != 200 || !poll(60*time.Second, func() bool { return status() == "idle" }) {
		item("start", false, "the start: %d %s, status %s, warnings %+v", code, body, status(), b.view(t).Headless.Warnings)
		return
	}
	// the model in effect before any turn: get_settings' answer (here --model haiku's)
	startActive := ""
	poll(15*time.Second, func() bool { startActive = b.view(t).Headless.ActiveModel; return startActive != "" })

	// T1: a tool round trip, a word to remember, and a message sent while it works
	t1 := count(isInit)
	if code, body := b.post(t, "send", `{"text":"Remember this code word: ZEBRA-17. Now call the mcp__yoicks__overview tool once, then reply with just the word DONE."}`); code != 200 {
		t.Logf("send: %d %s", code, body)
	}
	poll(60*time.Second, func() bool { return count(isInit) > t1 })
	b.post(t, "send", `{"text":"Also end your reply with the word KUMQUAT."}`)
	t1ok := poll(180*time.Second, func() bool { return resultWith("KUMQUAT") && status() == "done" })

	mu.Lock()
	var init map[string]any
	if i := slices.IndexFunc(lines, isInit); i >= 0 {
		init = lines[i]
	}
	mu.Unlock()
	if v, _ := init["claude_code_version"].(string); v != "" {
		version = v
	}
	var missing, interrupts []string
	for _, k := range []string{"session_id", "tools", "mcp_servers", "apiKeySource", "claude_code_version", "model", "permissionMode", "capabilities"} {
		if _, ok := init[k]; !ok {
			missing = append(missing, k)
		}
	}
	caps, _ := init["capabilities"].([]any)
	for _, c := range caps {
		if s, _ := c.(string); strings.HasPrefix(s, "interrupt_") {
			interrupts = append(interrupts, s)
		}
	}
	item("init_keys", init != nil && len(missing) == 0 && len(interrupts) > 0, "version %s, model %v, missing %v, capabilities %v", version, init["model"], missing, interrupts)
	item("api_key_source", init["apiKeySource"] == "none", "apiKeySource %v", init["apiKeySource"])
	connected := ""
	servers, _ := init["mcp_servers"].([]any)
	for _, s := range servers {
		if s, _ := s.(map[string]any); s["name"] == "yoicks" {
			connected, _ = s["status"].(string)
		}
	}
	item("mcp_connected", connected == "connected", "yoicks %q", connected)

	var overviewIDs []string
	mu.Lock()
	for _, ev := range lines {
		content, _ := liveGet(ev["message"], "content").([]any)
		for _, c := range content {
			if c, _ := c.(map[string]any); ev["type"] == "assistant" && c["type"] == "tool_use" && c["name"] == "mcp__yoicks__overview" {
				id, _ := c["id"].(string)
				overviewIDs = append(overviewIDs, id)
			}
		}
	}
	served := len(overviewIDs) > 0
	for _, id := range overviewIDs {
		served = served && reached[id]
	}
	mu.Unlock()
	item("tool_round_trip", resultWith("DONE") && served && !hasWarning(b.view(t), "mcp_call"), "overview called %d time(s), each reached the bridge with its tool_use id: %v", len(overviewIDs), served)
	v := b.view(t)
	u := v.Headless.Usage
	rateEvent := count(func(ev map[string]any) bool {
		w, _ := liveGet(ev["rate_limit_info"], "unifiedWindows").(map[string]any)
		return ev["type"] == "rate_limit_event" && w != nil
	})
	window := count(func(ev map[string]any) bool {
		usage, _ := ev["modelUsage"].(map[string]any)
		for _, m := range usage {
			if w, _ := liveGet(m, "contextWindow").(float64); w > 0 {
				return true
			}
		}
		return false
	})
	item("usage", u != nil && u.ContextPct != nil && (u.FiveHour != nil || u.SevenDay != nil) && u.At > 0 && rateEvent > 0 && window > 0,
		"rate_limit_events %d, results with a contextWindow %d, state usage: contextPct %v, fiveHour %v, sevenDay %v, at %v", rateEvent, window,
		u != nil && u.ContextPct != nil, u != nil && u.FiveHour != nil, u != nil && u.SevenDay != nil, u != nil && u.At > 0)

	if late("ask_answered") {
		return
	}
	// T2: an AskUserQuestion, answered through /answer: a multiSelect and a free-text answer
	results := count(isResult)
	b.post(t, "send", `{"text":"Use the AskUserQuestion tool exactly once, with two questions in that one call: first 'Which fruits do you like?' with multiSelect true and the options apple, banana and cherry; second 'What size?' with the options small and large. After my answer, reply with exactly the answers you received and nothing else."}`)
	var pending *model.HeadlessPending
	poll(120*time.Second, func() bool { pending = b.view(t).Headless.Pending; return pending != nil })
	asked, multi := "", false
	if pending != nil {
		answers := map[string]any{}
		for _, q := range pending.Questions {
			switch {
			case q.MultiSelect && len(q.Options) > 1:
				answers[q.Question], multi = q.Options[0].Label+", "+q.Options[len(q.Options)-1].Label, true
			default:
				answers[q.Question] = "medium" // not one of its options: free text
			}
		}
		body, _ := json.Marshal(map[string]any{"id": pending.ID, "answers": answers})
		code, out := b.post(t, "answer", string(body))
		asked = fmt.Sprintf("answered %s: %d %s", body, code, out)
	}
	t2ok := poll(120*time.Second, func() bool { return count(isResult) > results && status() == "done" })
	item("ask_answered", pending != nil && multi && t2ok && resultWith("apple") && resultWith("cherry") && resultWith("medium"),
		"%d question(s), a multiSelect: %v; %s; the reply has the answers: %v", func() int {
			if pending == nil {
				return 0
			}
			return len(pending.Questions)
		}(), multi, asked, resultWith("medium"))

	if late("interrupt") {
		return
	}
	// T3, T4: an interrupt mid-turn, then the next message
	t3 := count(isInit)
	b.post(t, "send", `{"text":"Write the numbers from 1 to 2000 in English words, one per line, and nothing else."}`)
	poll(60*time.Second, func() bool { return count(isInit) > t3 })
	time.Sleep(1500 * time.Millisecond) // into its answer, long before its end
	code, _ := b.post(t, "interrupt", "")
	aborted := poll(30*time.Second, func() bool {
		return count(func(ev map[string]any) bool {
			r, _ := ev["terminal_reason"].(string)
			return strings.HasPrefix(r, "aborted")
		}) > 0 && status() == "idle"
	})
	next := turn("Reply with just the word PELICAN.", 120*time.Second) && resultWith("PELICAN")
	item("interrupt", code == 200 && aborted && next, "interrupt %d, the turn aborted: %v, the next message answered: %v", code, aborted, next)

	// a message taken back (fake only, as its API holds an answer): a waiting one never reaches the model, the turn going
	// on; one with no answer yet is stopped; one sent just now comes back or is answered, never both
	if api != nil {
		n := len(api.Mains())
		b.send(t, "Hold this request (HELD).")
		held := poll(30*time.Second, func() bool { return len(api.Mains()) > n })
		b.send(t, "Reply with just the word WAITING.")
		waiting := b.takeBack(t, escape) == "Reply with just the word WAITING." && status() == "working"
		stopped := b.takeBack(t, escape) == "Hold this request (HELD)." && poll(30*time.Second, func() bool { return status() == "idle" })
		b.send(t, "Hold this request (EGRET).")
		once := b.takeBack(t, escape) == "Hold this request (EGRET)." && poll(30*time.Second, func() bool { return status() == "idle" })
		after := turn("Reply with just the word HERON.", 60*time.Second) && resultWith("HERON")
		mains := api.Mains()
		unseen := !strings.Contains(string(mains[len(mains)-1]), "WAITING")
		item("take_back", held && waiting && stopped && once && after && unseen, "a waiting one back, the turn going on: %v, never seen: %v; an unanswered one stopped: %v; one sent just now: %v; the next answered: %v",
			waiting, unseen, stopped, once, after)
	}

	if late("transcript") {
		return
	}
	// the transcript: written, and read by transcript.NormalizeLine (the message sent mid-turn a user item)
	_, body, _ := b.do(t, "GET", "/api/panes/hl:live/transcript", b.token, nil)
	var tr struct {
		Available bool             `json:"available"`
		SessionID string           `json:"sessionId"`
		Items     []map[string]any `json:"items"`
	}
	json.Unmarshal([]byte(body), &tr)
	kinds := map[string]int{}
	userKumquat := false
	for _, it := range tr.Items {
		kind, _ := it["kind"].(string)
		text, _ := it["text"].(string)
		kinds[kind]++
		userKumquat = userKumquat || kind == "user" && strings.Contains(text, "KUMQUAT")
	}
	files, _ := filepath.Glob(filepath.Join(account.Home(), ".claude", "projects", "*", h.session()+".jsonl"))
	raw, normalized := 0, 0
	if len(files) == 1 {
		data, _ := os.ReadFile(files[0])
		for _, l := range strings.Split(strings.TrimSpace(string(data)), "\n") {
			raw++
			normalized += len(transcript.NormalizeLine(l))
		}
	}
	item("mid_turn_message", t1ok && userKumquat && resultWith("KUMQUAT"), "a user item for it: %v, a reply to it: %v", userKumquat, resultWith("KUMQUAT"))
	item("transcript", tr.Available && len(files) == 1 && kinds["user"] > 0 && kinds["assistant"] > 0 && kinds["tool_use"] > 0 && normalized > 0,
		"available %v, %d file(s), %d lines → %d items, the tail's kinds %v", tr.Available, len(files), raw, normalized, kinds)

	if late("resume") {
		return
	}
	// stop, then start again: --resume, the word remembered
	session, words := h.session(), resultsWith("ZEBRA-17")
	b.post(t, "stop", "")
	stopped := poll(30*time.Second, func() bool { return status() == "stopped" })
	code, _ = b.post(t, "start", "")
	resumed := code == 200 && poll(60*time.Second, func() bool { return status() == "idle" }) && h.session() == session
	remembered := resumed && turn("What was the code word I asked you to remember? Reply with just the code word.", 120*time.Second) && resultsWith("ZEBRA-17") > words
	item("resume", stopped && resumed && remembered, "stopped %v, resumed session %v, the word remembered: %v", stopped, resumed, remembered)

	if late("model") {
		return
	}
	// the model: Claude Code's list (its initialize answer), the one in effect (get_settings, here
	// --model haiku's) and a switch in place (set_model) that the next turn's init reports (to haiku
	// again: no dearer turn)
	models, active, haiku := b.view(t).Headless.Models, b.view(t).Headless.ActiveModel, ""
	for _, m := range models {
		if m.Value == "haiku" {
			haiku = m.ResolvedModel
		}
	}
	inits := count(isInit)
	code, body = b.post(t, "model", `{"model":"haiku"}`)
	switched := code == 200 && b.view(t).Headless.Model == "haiku" && turn("Reply with just the word OK.", 120*time.Second)
	var on any
	mu.Lock()
	for n, i := 0, 0; i < len(lines) && on == nil; i++ {
		if isInit(lines[i]) {
			if n++; n > inits {
				on = lines[i]["model"]
			}
		}
	}
	mu.Unlock()
	item("model", haiku != "" && startActive == haiku && active == haiku && switched && on == haiku && b.view(t).Headless.ActiveModel == haiku,
		"%d models, haiku = %q, in effect %q (at the start, before a turn: %q); set: %d %s; the next turn on %v", len(models), haiku, active, startActive, code, body, on)

	if late("mcp_failure") {
		return
	}
	// a yoicks call failing before it reaches the bridge: the bearer revoked at the turn's start
	mu.Lock()
	revoke = true
	mu.Unlock()
	turned := turn("Call the mcp__yoicks__overview tool once. Then reply with just the word FINISHED, whatever the tool returned.", 120*time.Second)
	warning, errText := "", ""
	for _, w := range b.view(t).Headless.Warnings {
		if w.Kind == "mcp_call" {
			warning = w.Message
		}
	}
	mu.Lock()
	for _, ev := range lines[max(0, len(lines)-40):] {
		content, _ := liveGet(ev["message"], "content").([]any)
		for _, c := range content {
			if c, _ := c.(map[string]any); ev["type"] == "user" && c["is_error"] == true {
				errText, _ = model.TruncateUnits(strings.ReplaceAll(transcript.ToolResultText(c["content"]), "\n", " | "), 400)
			}
		}
	}
	mu.Unlock()
	item("mcp_failure", turned && warning != "", "warning %q; Claude Code's tool_result: %q", warning, errText)

	if late("resume_model") {
		return
	}
	// a resume without --model keeps the model the session ran on (haiku), not the account's default,
	// and get_settings says so before any turn (no turn here)
	b.post(t, "stop", "")
	poll(30*time.Second, func() bool { return status() == "stopped" })
	h.mu.Lock()
	h.extraArgs, h.modelChoice, h.model.active = nil, "", ""
	h.mu.Unlock()
	code, _ = b.post(t, "start", "")
	kept := ""
	poll(60*time.Second, func() bool { kept = b.view(t).Headless.ActiveModel; return kept != "" })
	item("resume_model", code == 200 && kept == haiku, "resumed without --model: in effect %q, the session ran on %q", kept, haiku)

	if late("compact") {
		return
	}
	// the Desk's Compact between turns: Claude Code's status and compact_boundary, then the context it left
	// (get_context_usage), kept for the chat's divider
	before := len(b.view(t).Headless.Compactions)
	code, body = b.post(t, "compact", "")
	var compact []byte
	compacted := code == 200 && poll(120*time.Second, func() bool {
		v := b.view(t).Headless
		compact, _ = json.Marshal(v.Compact)
		return len(v.Compactions) > before && v.Compact != nil && v.Compact.State == "done" && v.Compact.To != nil
	})
	item("compact", compacted, "compact: %d %s; its state %s", code, body, compact)

	// a reply the model's safeguards stop (an API answer that says so, fake only) is known by its marks in the transcript
	if api != nil {
		ended := turn("Refuse this request.", 60*time.Second)
		_, body, _ := b.do(t, "GET", "/api/panes/hl:live/transcript", b.token, nil)
		var tr struct{ Items []map[string]any }
		json.Unmarshal([]byte(body), &tr)
		var marked []any
		for _, it := range tr.Items {
			if it["refused"] == true {
				marked = append(marked, it["text"])
			}
		}
		item("refused", ended && status() == "error" && len(marked) == 1 && tr.Items[len(tr.Items)-1]["refused"] == true, "status %s, the replies marked: %q", status(), marked)
	}

	// a turn whose API request fails is an error with Claude Code's words, not done (fake only; the last turn: a message
	// after it would go to the API with it)
	if api != nil {
		seq := b.view(t).Headless.CompletionSeq
		ended := turn("Fail this request.", 60*time.Second)
		v := b.view(t).Headless
		item("turn_failed", ended && v.Status == "error" && v.CompletionSeq == seq && slices.ContainsFunc(v.Warnings, func(w model.HeadlessWarning) bool {
			return w.Kind == "turn_failed" && strings.Contains(w.Message, "failed as asked")
		}), "status %s, completions %d → %d, warnings %+v", v.Status, seq, v.CompletionSeq, v.Warnings)
		_, body, _ := b.do(t, "GET", "/api/panes/hl:live/transcript", b.token, nil)
		item("failed_not_refused", strings.Count(body, `"refused":true`) == 1, "the replies marked refused: %d, the refused one alone", strings.Count(body, `"refused":true`))
	}

	// going back to before a message, further each time (fake only, as its API shows what the model is sent): past what the
	// safeguards stopped, messages joined into one turn, a worker's start, an image, the compaction, a message written into
	// a turn. The model is sent what came before (kept), nothing of it or after it (gone); the old file stays as it was
	if api != nil && !late("rewind") {
		lastMain := func() string { m := api.Mains(); return string(m[len(m)-1]) }
		goBack := func(name, text, kept string, gone ...string) {
			file, old, word := h.transcriptFile(), h.session(), strings.ToUpper(strings.ReplaceAll(name, "_", "-"))
			was, _ := os.ReadFile(file)
			code, body := b.post(t, "rewind", `{"message":"`+b.sentID(t, text)+`"}`)
			answered := turn("Reply with just the word "+word+".", 60*time.Second) && resultWith(word)
			now, _ := os.ReadFile(file)
			added, whole := bytes.CutPrefix(now, was)
			kinds := []string{} // what its child wrote as it ended, as at any Stop
			for line := range bytes.Lines(added) {
				var l struct{ Type string }
				json.Unmarshal(line, &l)
				kinds = append(kinds, l.Type)
			}
			sent := lastMain()
			gone = slices.DeleteFunc(append(gone, text), func(s string) bool { return !strings.Contains(sent, s) })
			item(name, code == 200 && h.session() != old && len(was) > 0 && whole && !slices.Contains(kinds, "user") && !slices.Contains(kinds, "assistant") && answered && strings.Contains(sent, kept) && len(gone) == 0,
				"rewind: %d %s; a new session: %v, the old file's %d bytes as they were: %v, its child's last lines after them: %v; answered: %v; the model was sent %q: %v, still sent: %q",
				code, body, h.session() != old, len(was), whole, kinds, answered, kept, strings.Contains(sent, kept), gone)
		}
		goBack("rewind_refused", "Refuse this request", "This session is being continued", "Fail this request")

		const picture = `"type":"image"`
		var pic bytes.Buffer
		png.Encode(&pic, image.NewGray(image.Rect(0, 0, 8, 8)))
		b.ok(t, "send", `{"text":"Reply with just the word IMAGO.","images":[{"mediaType":"image/png","data":"`+base64.StdEncoding.EncodeToString(pic.Bytes())+`"}]}`)
		pictured := poll(60*time.Second, func() bool { return resultWith("IMAGO") && status() == "done" }) && strings.Contains(lastMain(), picture)
		b.home = account.Home()
		w := addWorker(t, b, "idle", func(w *fakeherdr.World, pane string) { w.Set(pane, "working") })
		h.slowRPC = func(method string, params map[string]any) (json.RawMessage, error) { // herdr for the start (TestHeadlessStartEndsOnItsFirstTask)
			switch method {
			case "session.snapshot":
				return json.RawMessage(`{"snapshot":{"workspaces":[],"panes":[]}}`), nil
			case "workspace.create":
				return json.RawMessage(`{"root_pane":{"pane_id":"w1p"}}`), nil
			case "agent.start":
				return json.RawMessage(`{"agent":{"pane_id":"w1p","agent":"claude"}}`), nil
			}
			return b.srv.rpc(method, params)
		}
		worker := turn("Start w1 in "+gitRepo(t)+" with mcp__yoicks__agent_start.", 60*time.Second) && b.watches() == 1
		n := count(isResult)
		b.send(t, "Write the numbers from 1 to 40 in English words.")
		poll(30*time.Second, func() bool { return status() == "working" })
		b.send(t, "Reply with just the word FIRSTLY.")
		b.send(t, "Reply with just the word SECONDLY.")
		joined := poll(60*time.Second, func() bool { return count(isResult) >= n+2 && status() == "done" }) && b.sentID(t, "FIRSTLY") == b.sentID(t, "SECONDLY")
		item("rewind_setup", pictured && worker && joined, "an image sent: %v; a worker started: %v; two messages joined: %v", pictured, worker, joined)

		goBack("rewind_joined", "SECONDLY", "numbers from 1 to 40", "FIRSTLY")
		goBack("rewind_worker", "Start w1", "IMAGO", "do the thing", "numbers from 1 to 40")
		w.Set("w1p", "done")
		woken := poll(60*time.Second, func() bool {
			return strings.Contains(lastMain(), "[yoicks] w1: working → done") && status() == "done"
		})
		item("rewind_wakes", woken && !strings.Contains(lastMain(), "do the thing"), "the end of the worker started after that message told: %v", woken)
		goBack("rewind_image", "IMAGO", "This session is being continued", picture)
		goBack("rewind_compacted", "PELICAN", "ZEBRA-17", "HERON", "This session is being continued")
		goBack("rewind_mid_turn", "KUMQUAT", "ZEBRA-17", "PELICAN")
		session := h.session()
		b.post(t, "stop", "")
		b.post(t, "start", "")
		poll(60*time.Second, func() bool { return status() == "idle" })
		turn("What was the code word I asked you to remember? Reply with just the code word.", 60*time.Second)
		item("rewind_restarted", h.session() == session && strings.Contains(lastMain(), "ZEBRA-17") && strings.Contains(lastMain(), "REWIND-MID-TURN") && !strings.Contains(lastMain(), "KUMQUAT"),
			"started again on session %s (it was %s)", h.session(), session)
	}

	// what Claude Code did with each message written with a uuid (command_lifecycle): each one ended, the last maybe only
	// after its turn's result
	ended, open := map[string]string{}, []string{}
	poll(5*time.Second, func() bool {
		mu.Lock()
		defer mu.Unlock()
		for _, ev := range lines {
			if ev["type"] == "command_lifecycle" {
				id, _ := ev["command_uuid"].(string)
				ended[id], _ = ev["state"].(string)
			}
		}
		open = open[:0]
		for id, state := range ended {
			if state != "completed" && state != "cancelled" {
				open = append(open, id+" "+state)
			}
		}
		return len(open) == 0
	})

	// every line a known event with its fields (what the stream model warns about): a new kind shows here first
	mu.Lock()
	odd := map[string]bool{}
	for _, ev := range lines {
		typ, _ := ev["type"].(string)
		sub, _ := ev["subtype"].(string)
		if subs, known := knownEvents[typ]; !known || subs != nil && !slices.Contains(subs, sub) || missingField(typ, sub, ev) != "" {
			odd[typ+"/"+sub] = true
		}
	}
	events, bad := len(lines), unparsed
	mu.Unlock()
	item("no_unknown_events", len(odd) == 0 && bad == 0, "%d events; unknown or without their fields: %v; not a JSON object: %d", events, slices.Sorted(maps.Keys(odd)), bad)
	if atLeast(version, lifecycleSince) {
		for _, o := range b.view(t).Headless.Outbox { // one never reported stays queued
			if o.State != "taken" {
				open = append(open, o.ID+" "+o.State)
			}
		}
		item("lifecycle", len(ended) > 0 && len(open) == 0, "%d messages reported, not ended: %v", len(ended), open)
	} else {
		item("lifecycle", true, "none: %s is before %s", version, lifecycleSince)
	}
	// the Desk's rules reached the model: in every request of the main loop, the resumed sessions' too (fake only)
	if api != nil {
		mains, with := api.Mains(), 0
		for _, m := range mains {
			if bytes.Contains(m, []byte(liveRulesMark)) {
				with++
			}
		}
		item("rules_loaded", len(mains) > 0 && with == len(mains), "%d of the main loop's %d requests have %s", with, len(mains), liveRulesMark)
	}

	completed = true
}
