package app

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/modelcontextprotocol/go-sdk/mcp"
	"github.com/y011d4/herdr-yoicks/internal/desk"
)

// trLine is a transcript line of typ at 06:<min> on 2026-12-21, its message's content (a string, or blocks).
func trLine(typ string, min int, content any) string {
	b, _ := json.Marshal(map[string]any{"type": typ, "timestamp": fmt.Sprintf("2026-12-21T06:%02d:00Z", min), "message": map[string]any{"role": typ, "content": content}})
	return string(b) + "\n"
}

func toolUse(min int, id, name string, input map[string]any) string {
	return trLine("assistant", min, []any{map[string]any{"type": "tool_use", "id": id, "name": name, "input": input}})
}

func toolResult(min int, id, text string) string {
	return trLine("user", min, []any{map[string]any{"type": "tool_result", "tool_use_id": id, "content": []any{map[string]any{"type": "text", "text": text}}}})
}

// What a Desk's record has: its posts, each with its topic, the user's words, the questions and their answers, what it
// sent its workers and what it read of their screens, whole, from before a compaction too; not the lines Claude Code and
// yoicks write as the user, a compaction's summary, a subagent's words, another tool's result or a line still written,
// which is read once it is whole. Another file (a Clear's new session) begins afresh.
func TestDeskPast(t *testing.T) {
	file := filepath.Join(t.TempDir(), "s.jsonl")
	long := strings.Repeat("screen line\n", 1000) + "the end of it"
	summary, _ := json.Marshal(map[string]any{"type": "user", "isCompactSummary": true, "message": map[string]any{"content": "SUMMARY"}})
	os.WriteFile(file, []byte(trLine("user", 1, "make it blue\n[yoicks] w9: working → done")+
		toolUse(2, "t1", "mcp__yoicks__agent_start", map[string]any{"name": "w1", "task": "Do it.\nThen stop."})+
		toolResult(2, "t1", "started w1")+
		assistantLine("2026-12-21T06:03:00Z", false, "<!-- topic paint (w1): blue -->\nHanded over.\n\n---\n\nAnd a word.")+
		`{"type":"system","subtype":"compact_boundary","timestamp":"2026-12-21T06:04:00Z"}`+"\n"+string(summary)+"\n"+
		trLine("user", 5, "[yoicks] w1: working → done")+
		trLine("user", 5, "<task-notification>x</task-notification>")+
		toolUse(6, "t2", "mcp__yoicks__agent_read", map[string]any{"name": "w1"})+
		toolResult(6, "t2", long)+
		toolUse(7, "t3", "mcp__yoicks__agent_prompt", map[string]any{"name": "w1", "text": "One more:\nthe door."})+
		toolUse(8, "t4", "AskUserQuestion", map[string]any{"questions": []any{map[string]any{"question": "Which?", "options": []any{map[string]any{"label": "Matte", "description": "no shine"}}}}})+
		toolResult(9, "t4", "Your answer: Matte")+
		toolUse(9, "t5", "mcp__yoicks__overview", map[string]any{})+
		toolResult(9, "t5", "an overview")+
		assistantLine("2026-12-21T06:10:00Z", true, "a subagent's")+
		strings.TrimSuffix(trLine("user", 11, "half a line"), "\n")), 0o600)
	var p deskPast
	check := func(file string, want ...string) {
		t.Helper()
		if _, err := p.search(file, searchIn{Words: []string{"x"}}, time.UTC); err != nil {
			t.Fatal(err)
		}
		var got []string
		for _, r := range p.recs {
			got = append(got, fmt.Sprintf("%s %s #%s %s", time.UnixMilli(r.at).UTC().Format("04"), r.who, r.topic, r.text))
		}
		if g, w := strings.Join(got, "\n|"), strings.Join(want, "\n|"); g != w {
			t.Errorf("got\n%.2000s\nwant\n%.2000s", g, w)
		}
	}
	want := []string{"01 the user # make it blue", "02 you, to w1 #paint Do it.\nThen stop.",
		"03 you #paint <!-- topic paint (w1): blue -->\nHanded over.", "03 you # And a word.", "06 w1's screen #paint " + long,
		"07 you, to w1 #paint One more:\nthe door.", "08 your question # Which?\n- Matte: no shine", "09 the user's answer # Your answer: Matte"}
	check(file, want...)
	f, err := os.OpenFile(file, os.O_APPEND|os.O_WRONLY, 0o600)
	if err != nil {
		t.Fatal(err)
	}
	f.WriteString("\n" + trLine("user", 12, "and more"))
	f.Close()
	check(file, append(want, "11 the user # half a line", "12 the user # and more")...)
	cleared := filepath.Join(t.TempDir(), "s2.jsonl")
	os.WriteFile(cleared, []byte(trLine("user", 20, "hello")), 0o600)
	check(cleared, "20 the user # hello")
	check("")
	if _, err := p.search(file+".gone", searchIn{Words: []string{"x"}}, time.UTC); err == nil {
		t.Error("a file that can't be read: no error")
	}
}

func rec(day int, who, text string) record {
	return record{at: time.Date(2026, 12, day, 12, 0, 0, 0, time.UTC).UnixMilli(), who: who, text: text}
}

// Words are found whatever their case and width, a Japanese one of two letters too; those with more of the words come
// first, then the newest; the dates narrow it; an answer has at most searchMax of them, each cut around its match, and
// says how to go on.
func TestSearchRecords(t *testing.T) {
	recs := []record{rec(1, "you", "CSV の文字化けを直した"), rec(2, "the user", "ｃｓｖ　の話"), rec(3, "you", "ﾊﾞｯｸﾞの検索と csv の文字化け"),
		rec(4, "you", strings.Repeat("あ", 500)+"バッグ"+strings.Repeat("い", 500))}
	for _, c := range []struct {
		in   searchIn
		want string // the posts found, in order
	}{
		{searchIn{Words: []string{"検索"}}, "[2]"},
		{searchIn{Words: []string{"csv"}}, "[2] [1] [0]"},
		{searchIn{Words: []string{"ＣＳＶ", "文字化け", "csv"}}, "[2] [0] [1]"},
		{searchIn{Words: []string{"csv 文字化け"}}, "[2] [0] [1]"},
		{searchIn{Words: []string{"バッグ"}}, "[3] [2]"},
		{searchIn{Words: []string{"ﾊﾞｯｸﾞ"}}, "[3] [2]"},
		{searchIn{Words: []string{"csv"}, From: "2026-12-02", To: "2026-12-02"}, "[1]"},
		{searchIn{From: "2026-12-03"}, "[3] [2]"},
		{searchIn{Words: []string{"nothing"}}, ""},
	} {
		text, err := searchRecords(recs, c.in, time.UTC)
		if err != nil {
			t.Fatal(err)
		}
		var got []string
		for l := range strings.SplitSeq(text, "\n") {
			if strings.HasPrefix(l, "[") {
				got = append(got, strings.Fields(l)[0])
			}
		}
		if strings.Join(got, " ") != c.want {
			t.Errorf("%+v: got %v, want %s\n%s", c.in, got, c.want, text)
		}
	}
	text, _ := searchRecords(recs, searchIn{Words: []string{"バッグ"}}, time.UTC)
	if !strings.Contains(text, "[3] 2026-12-04 12:00 you: …あ") || !strings.Contains(text, "あバッグい") || len([]rune(text)) > 800 {
		t.Errorf("cut around its match: %s", text)
	}
	// what was said goes before a screen with as many of the words
	seen := rec(2, "w1's screen", "csv")
	seen.screen = 1
	if text, _ := searchRecords([]record{rec(1, "you", "csv"), seen}, searchIn{Words: []string{"csv"}}, time.UTC); strings.Index(text, "[0]") > strings.Index(text, "[1]") {
		t.Errorf("a screen first: %s", text)
	}
	for _, in := range []searchIn{{}, {Words: []string{" "}}, {Words: []string{"csv"}, From: "yesterday"}, {Post: new(4)}, {Post: new(-1)}} {
		if text, err := searchRecords(recs, in, time.UTC); err == nil {
			t.Errorf("%+v: no error: %s", in, text)
		}
	}
}

// Neither a list of posts nor one post is ever longer than its limit, and skip goes on from there to the last.
func TestSearchLimits(t *testing.T) {
	var recs []record
	for range 45 {
		recs = append(recs, rec(1, "w1's screen", strings.Repeat("字", 15_000)+"\n[0] fake"))
	}
	for skip, want := range map[int]int{0: 20, 20: 20, 40: 5, 60: 0} {
		text, err := searchRecords(recs, searchIn{Words: []string{"字"}, Skip: skip}, time.UTC)
		if n := strings.Count(text, "\n["); err != nil || n != want || len([]rune(text)) > 8000 || strings.Contains(text, fmt.Sprintf("skip %d", skip+20)) != (skip < 40-1) {
			t.Errorf("skip %d: %d posts, %d letters, %v", skip, n, len([]rune(text)), err)
		}
	}
	letters := 0
	for skip := 0; ; {
		text, err := searchRecords(recs, searchIn{Post: new(7), Skip: skip}, time.UTC)
		if err != nil || len([]rune(text)) > 8000 {
			t.Fatalf("skip %d: %d letters, %v", skip, len([]rune(text)), err)
		}
		_, whole, _ := strings.Cut(text, "\n> ")
		letters += strings.Count(strings.Split(whole, "\n[")[0], "字")
		_, next, more := strings.Cut(text, "with skip ")
		if !more {
			if !strings.Contains(text, "\n> [0] fake") { // a post's line never passes for one of the list's
				t.Error(text)
			}
			break
		}
		fmt.Sscan(next, &skip)
	}
	if letters != 15_000 {
		t.Errorf("read %d letters of 15000", letters)
	}
}

// past is the records of a transcript with one post, text.
func past(t *testing.T, text string) []record {
	t.Helper()
	file := filepath.Join(t.TempDir(), "s.jsonl")
	os.WriteFile(file, []byte(assistantLine("2026-12-21T06:00:00Z", false, text)), 0o600)
	var p deskPast
	if _, err := p.search(file, searchIn{Post: new(0)}, time.UTC); err != nil {
		t.Fatal(err)
	}
	return p.recs
}

// No key comes out, in a list or a post read whole, nor can one be found by its letters.
func TestSearchMasksSecrets(t *testing.T) {
	hex := "0123456789abcdef0123456789abcdef" // made up, as every one here
	type key struct{ text, secret string }
	keys := []key{
		{"open http://100.64.0.1:8390/#token=" + hex + " now", hex},
		{"open https://pc.example.ts.net/?token=" + hex + hex, hex},
		{"  http://100.64.0.1:8390/#token=0123456789abcdef01\n  23456789abcdef  ", "23456789abcdef"}, // wrapped by a screen
		{"cookie yoicks_" + hex, hex},
		{`"Authorization": "Bearer abcdefghijKLMNOP.qrst"`, "abcdefghijKLMNOP"},
		{"export API_KEY='zyxw-9876-vuts'", "zyxw-9876"},
		{"eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.c2lnbmF0dXJl", "c2lnbmF0dXJl"},
		{"git clone https://me:hunter2@example.com/r", "hunter2"},
		{"-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1r\nAAAA\n-----END OPENSSH PRIVATE KEY-----", "b3BlbnNzaC1r"},
	}
	for p := range strings.FieldsSeq("ghp_ gho_ ghu_ ghs_ ghr_ github_pat_ sk-ant-api03- xoxb- glpat- npm_ tskey-auth- AKIA AIza") {
		keys = append(keys, key{p + strings.Repeat("x7Y", 12), "x7Yx7Y"})
	}
	for _, c := range keys {
		recs := past(t, "look "+c.text+" look")
		for _, in := range []searchIn{{Words: []string{"look"}}, {Post: new(0)}} {
			if text, err := searchRecords(recs, in, time.UTC); err != nil || strings.Contains(text, c.secret) || !strings.Contains(text, "***") || !strings.Contains(text, " look") {
				t.Errorf("%q: %v %s", c.text, err, text)
			}
		}
		if text, _ := searchRecords(recs, searchIn{Words: []string{c.secret}}, time.UTC); strings.Contains(text, "[0]") {
			t.Errorf("%q found by its letters", c.secret)
		}
	}
	plain := "24a00c26 fixed the token count of login-redirect, PR #12 (https://github.com/o/r/pull/12), トークン: 期限切れ"
	if text, _ := searchRecords(past(t, plain), searchIn{Post: new(0)}, time.UTC); !strings.Contains(text, plain) {
		t.Errorf("no key in it: %s", text)
	}
}

// The search tool reads its own Desk's record alone: another Desk's words, of its account or another's, are never
// found, and no input names one. What a compaction cut off is still found.
func TestHeadlessSearchOwnDesk(t *testing.T) {
	log, home := fakeClaudeEnv(t)
	state := t.TempDir()
	var defs []desk.OrchestratorDef
	for name, account := range map[string]string{"h1": ".claude", "h2": ".claude", "h3": ".config/claude/other"} {
		env := map[string]string{"FAKECLAUDE_LOG": log, "CLAUDE_CONFIG_DIR": filepath.Join(home, account)}
		defs = append(defs, desk.OrchestratorDef{Name: name, Env: env}.In(state))
	}
	b := startBridge(t, desk.Config{StateDir: state, DataDir: state, Orchestrators: defs}, nil, nil)
	t.Cleanup(b.srv.shutdownHeadless)
	post := func(name, action, body string) {
		t.Helper()
		if status, res, _ := b.do(t, "POST", "/api/orchestrators/"+name+"/"+action, b.token, []byte(body)); status != 200 {
			t.Fatalf("%s %s: %d %s", name, action, status, res)
		}
	}
	search := func(name string, args map[string]any) (string, bool) {
		t.Helper()
		h := b.srv.headless[name]
		cs, err := mcpClient(t, h.mcpURL, bearer(h))
		if err != nil {
			t.Fatal(err)
		}
		res, err := cs.CallTool(context.Background(), &mcp.CallToolParams{Name: "search", Arguments: args})
		if err != nil {
			return err.Error(), true
		}
		return res.Content[0].(*mcp.TextContent).Text, res.IsError
	}
	has := func(name, words string) {
		t.Helper()
		waitUntil(t, 10*time.Second, name+"'s "+words, func() bool {
			text, _ := os.ReadFile(b.srv.headless[name].transcriptFile())
			return strings.Contains(string(text), words)
		})
	}
	for _, d := range defs {
		post(d.Name, "start", "")
		waitUntil(t, 10*time.Second, d.Name+" started", func() bool { return bearer(b.srv.headless[d.Name]) != "" })
		if text, isErr := search(d.Name, map[string]any{"words": []string{"zebra"}}); isErr || strings.Contains(text, "zebra of") {
			t.Errorf("%s with no record yet: %s", d.Name, text)
		}
		post(d.Name, "send", `{"text":"zebra of `+d.Name+`"}`)
		has(d.Name, "zebra of "+d.Name)
	}
	post("h1", "send", `{"text":"/compact"}`)
	has("h1", "compact_boundary")
	for _, d := range defs {
		text, isErr := search(d.Name, map[string]any{"words": []string{"zebra"}})
		if own := strings.Count(text, "zebra of "+d.Name); isErr || own == 0 || strings.Count(text, "zebra of ") != own {
			t.Errorf("%s: %s", d.Name, text)
		}
		for _, extra := range []string{"desk", "name", "file", "session"} {
			if text, isErr := search(d.Name, map[string]any{"words": []string{"zebra"}, extra: "h2"}); !isErr {
				t.Errorf("%s took a %s: %s", d.Name, extra, text)
			}
		}
	}
}
