package app

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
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

func toolResult(min int, id, text string, failed ...bool) string {
	return trLine("user", min, []any{map[string]any{"type": "tool_result", "tool_use_id": id, "is_error": len(failed) > 0, "content": []any{map[string]any{"type": "text", "text": text}}}})
}

// What a Desk's record has: its posts, each with its topic, the user's words, the questions and their answers, what it
// sent its workers and what it read of their screens, whole, from before a compaction too; not the lines Claude Code and
// yoicks write as the user, a compaction's summary, a subagent's words, another tool's result or a line still written,
// which is read once it is whole. Another file (a Clear's new session) begins afresh.
func TestDeskPast(t *testing.T) {
	file := filepath.Join(t.TempDir(), "s.jsonl")
	long := strings.Repeat("screen line\n", 1000) + "the end of it"
	summary, _ := json.Marshal(map[string]any{"type": "user", "isCompactSummary": true, "message": map[string]any{"content": "SUMMARY"}})
	os.WriteFile(file, []byte(trLine("user", 1, "make it blue\n[yoicks] w9: working → done\n[Request interrupted by user for tool use]")+
		toolUse(2, "t1", "mcp__yoicks__agent_start", map[string]any{"name": "w1", "task": "Do it.\nThen stop."})+
		toolResult(2, "t1", "started w1")+
		assistantLine("2026-12-21T06:03:00Z", false, "<!-- topic empty (w1) -->\n\n---\n\n<!-- topic paint (w1): blue -->\nHanded over.\n\n---\n\nAnd a word.")+
		`{"type":"system","subtype":"compact_boundary","timestamp":"2026-12-21T06:04:00Z"}`+"\n"+string(summary)+"\n"+
		trLine("user", 5, "[yoicks] w1: working → done")+
		trLine("user", 5, "<task-notification>x</task-notification>")+
		toolUse(6, "t2", "mcp__yoicks__agent_read", map[string]any{"name": "w1"})+
		toolResult(6, "t2", long)+
		toolUse(7, "t3", "mcp__yoicks__agent_prompt", map[string]any{"name": "w1", "text": "One more:\nthe door."})+
		toolResult(7, "t3", "task not sent: w1 waits on a question in its pane")+
		assistantLine("2026-12-21T06:07:00Z", false, "<!-- topic door (w1): moved on -->\nIt waits.")+
		toolUse(8, "t4", "AskUserQuestion", map[string]any{"questions": []any{map[string]any{"question": "Which?", "header": "Paint", "options": []any{
			map[string]any{"label": "Matte", "description": "no shine", "preview": "▒▒"}}}}})+
		toolResult(9, "t4", "Your answer: Matte")+
		toolUse(9, "t5", "mcp__yoicks__overview", map[string]any{})+
		toolResult(9, "t5", "an overview")+
		toolUse(9, "t6", "AskUserQuestion", map[string]any{"questions": []any{}})+
		toolResult(9, "t6", deferredMessage, true)+
		toolUse(9, "t8", "AskUserQuestion", map[string]any{"questions": []any{}})+toolResult(9, "t8", "another question came", true)+
		toolUse(9, "t9", "AskUserQuestion", map[string]any{"questions": []any{}})+toolResult(9, "t9", clarify(nil, nil), true)+
		toolUse(9, "t7", "mcp__yoicks__agent_start", map[string]any{"name": "w1", "task": "Other work."})+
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
		"03 you # <!-- topic empty (w1) -->", "03 you #paint <!-- topic paint (w1): blue -->\nHanded over.", "03 you # And a word.", "06 w1's screen #paint " + long,
		"07 you, to w1 (not delivered) #paint One more:\nthe door.", "07 you #door <!-- topic door (w1): moved on -->\nIt waits.",
		"08 your question # Paint\nWhich?\n- Matte: no shine\n▒▒", "09 answer to your question # Your answer: Matte", "09 answer to your question # " + clarify(nil, nil), "09 you, to w1 # Other work."}
	check(file, want...)
	was, _ := os.ReadFile(file)
	os.WriteFile(file, append(was, "\n"+trLine("user", 12, "and more")...), 0o600)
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
	recs := []record{rec(1, "you", "CSV の文字化けを直した"), rec(2, "the user", "ｃｓｖ　の話"), rec(3, "you", "ﾊﾞｯｸﾞの検索と csv の文字化け ｳﾞｧｲｵﾘﾝ"),
		rec(4, "you", strings.Repeat("あ", 500)+"バッグ"+strings.Repeat("い", 500)), {who: "you, to fix-login", worker: "fix-login", topic: "door", text: "Do it."}}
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
		{searchIn{Words: []string{"ヴァイオリン"}}, "[2]"},
		{searchIn{Words: []string{"csv"}, From: "2026-12-02", To: "2026-12-02"}, "[1]"},
		{searchIn{From: "2026-12-03"}, "[3] [2]"},
		{searchIn{Words: []string{"FIX-LOGIN"}}, "[4]"}, // whose task it was, and its topic: not in its words
		{searchIn{Words: []string{"door"}}, "[4]"},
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
	if text, _ := searchRecords([]record{rec(1, "you", "longest "+strings.Repeat("い", 500)+" csv")}, searchIn{Words: []string{"csv", "longest"}}, time.UTC); !strings.Contains(text, "longest") {
		t.Errorf("cut around its longest word: %s", text)
	}
	text, _ := searchRecords(recs, searchIn{Words: []string{"バッグ"}}, time.UTC)
	if !strings.Contains(text, "[3] 2026-12-04 12:00 you: …あ") || !strings.Contains(text, "あバッグい") || len([]rune(text)) > 800 {
		t.Errorf("cut around its match: %s", text)
	}
	// what was said goes before a screen with as many of the words
	seen := record{at: recs[1].at, who: "w1's screen", screen: 1, text: "csv"}
	if text, _ := searchRecords([]record{rec(1, "you", "csv"), seen}, searchIn{Words: []string{"csv"}}, time.UTC); strings.Index(text, "[0]") > strings.Index(text, "[1]") {
		t.Errorf("a screen first: %s", text)
	}
	for _, in := range []searchIn{{}, {Words: []string{" "}}, {Words: []string{"csv"}, From: "yesterday"}, {Post: new(5)}, {Post: new(-1)}} {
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
	if text, err := searchRecords(recs, searchIn{Post: new(7), Skip: math.MaxInt}, time.UTC); err != nil || strings.Contains(text, "more letters") {
		t.Errorf("past its end: %v %s", err, text)
	}
	for skip, want := range map[int]int{0: 20, 20: 20, 40: 5, 60: 0} {
		text, err := searchRecords(recs, searchIn{Words: []string{"字"}, Skip: skip}, time.UTC)
		if n := strings.Count(text, "\n["); err != nil || n != want || len([]rune(text)) > 8000 || strings.Contains(text, fmt.Sprintf("skip %d", skip+20)) != (skip < 40-1) {
			t.Errorf("skip %d: %d posts, %d letters, %v", skip, n, len([]rune(text)), err)
		}
	}
	whole, skip := "", 0
	for more := true; more; {
		text, err := searchRecords(recs, searchIn{Post: new(7), Skip: skip}, time.UTC)
		if err != nil || len([]rune(text)) > 8000 {
			t.Fatalf("skip %d: %d letters, %v", skip, len([]rune(text)), err)
		}
		_, page, _ := strings.Cut(text, "\n> ")
		whole += strings.Split(page, "\n[")[0]
		_, page, more = strings.Cut(text, "with skip ")
		fmt.Sscan(page, &skip)
	}
	if n := strings.Count(whole, "字"); n != 15_000 || !strings.Contains(whole, "\n> [0] fake") { // a post's line never passes for one of the list's
		t.Errorf("read %d letters of 15000, ending %q", n, whole[max(0, len(whole)-40):])
	}
}

// past is the records of a transcript with one post, text.
func past(text string) []record {
	var p deskPast
	p.read([]byte(assistantLine("2026-12-21T06:00:00Z", false, text)))
	return p.recs
}

// No key comes out, in a list or a post read whole, nor can one be found by its letters.
func TestSearchMasksSecrets(t *testing.T) {
	hex := "0123456789abcdef0123456789abcdef" // made up, as every one here
	type key struct{ text, secret string }
	keys := []key{
		{"open http://100.64.0.1:8390/#token=" + hex + " now", hex},
		{"open https://pc.example.ts.net/?token=" + hex + hex, hex},
		{"cookie yoicks_" + hex, hex},
		{`"Authorization": "Bearer abcdefghijKLMNOP.qrst"`, "abcdefghijKLMNOP"},
		{"export API_KEY='zyxw-9876-vuts'", "zyxw-9876"},
		{"eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.c2lnbmF0dXJl", "c2lnbmF0dXJl"},
		{"git clone https://me:hunter2@example.com/r", "hunter2"}, {"https://ghp_abc:x-oauth-basic@example.com/r", "ghp_abc"},
		{"password: hunter2", "hunter2"}, {"password：zyxw9876", "zyxw"}, {"**Token:** zyxw9876", "zyxw"}, {"`API_KEY`: `zyxw9876`", "zyxw"},
		{`{\"password\": \"correct horse battery\"}`, "horse"}, {`password="zyxw\"9876 vuts"`, "vuts"}, {`password="0123456789abcdef vuts"`, "vuts"},
		{"export DB_PASS=zyxw", "zyxw"}, {"ENCRYPTION_KEY=zyxw9876", "zyxw"}, {"token=Bearer zyxw9876", "zyxw"}, {"Bearer zyxw9876", "zyxw"},
		{"Cookie: a=b1; session=zyxw", "zyxw"}, {"#token=" + hex + "\nCookie: a=zyxw", "zyxw"}, {"redis://:zyxw@cache:6379", "zyxw"},
		{"{\"out\":\"ok\\nghp_" + strings.Repeat("x7Y", 12) + "\"}", "x7Y"},
		{"Bearer eyJhbGciOiJIUzI1NiJ9eyJ\n  zdWIiOiIxMjM0In0c2lnbmF0", "zdWIi"},
		{"│ #token=0123456789 │\n│ abcdef0123456789abcdef │", "abcdef"},
		{"-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1r\nAAAA\n-----END OPENSSH PRIVATE KEY-----", "b3BlbnNzaC1r"},
		{"PRIVATE_KEY=\"-----BEGIN PRIVATE KEY-----\nb3BlbnNzaC1r\nAAAA\n-----END PRIVATE KEY-----\"", "b3BlbnNzaC1r"},
		// lines of a .env: neither a key nor an empty value goes on in a line that begins with the next one's name
		{"GITHUB_TOKEN = ghp_" + strings.Repeat("x7Y", 12) + "\nAWS_SECRET_ACCESS_KEY = zyxw", "zyxw"},
		{"#token=" + hex + "\nDB-Password: zyxw", "zyxw"}, {"+API_TOKEN=\n+DB_PASSWORD = zyxw", "zyxw"}, {"API_TOKEN=\nCookie: a=b1; session=zyxw", "zyxw"}, {"Cookie:\n  access_token=a; sid=zyxw", "zyxw"},
		{"ghp_" + strings.Repeat("x7Y", 12) + "\n" + strings.Repeat("vuts", 5) + ": 401", "vuts"}, {"password:\n  secret123Q==", "123Q"}, // no names
		{"-----BEGIN OpenSSH PRIVATE KEY-----\nb3BlbnNzaC1r\n", "b3BlbnNzaC1r"},
		// a private key in a string per line
		{"privateKey = \"  -----BEGIN PRIVATE KEY-----\\n\" +\n\"b3BlbnNzaC1r\\n\" +\n\"-----END PRIVATE KEY-----\"", "b3BlbnNzaC1r"},
		{"private_key = (b\"-----BEGIN PRIVATE KEY-----\\n\"\n b\"b3BlbnNzaC1r\\n\"\n b\"-----END PRIVATE KEY-----\")", "b3BlbnNzaC1r"},
		// a quote in a quoted value, closed or cut off
		{`password="zyxw\"9876 vuts` + "\n", "vuts"}, {`password='zyxw\'9876 vuts'`, "vuts"}, {`password='zyxw\'9876 vuts` + "\n", "vuts"}, {`password=\'zyxw vuts`, "vuts"},
	}
	for i := 1; i < 32; i++ { // wrapped by a screen, anywhere: the longer part
		for _, before := range []string{"http://100.64.0.1:8390/#token=", "curl -H 'Authorization: Bearer ", "Bearer "} {
			keys = append(keys, key{before + hex[:i] + "  \n  " + hex[i:] + " ", []string{hex[i:], hex[:i]}[i/17]})
		}
	}
	for p := range strings.FieldsSeq("ghp_ gho_ ghu_ ghs_ ghr_ github_pat_ sk-ant-api03- xoxb- glpat- npm_ tskey-auth- AKIA AIza") {
		keys = append(keys, key{p + strings.Repeat("x7Y", 12), "x7Yx7Y"})
	}
	for _, c := range keys {
		recs := past("look " + c.text + " look")
		recs[0].who, recs[0].worker = "you, to "+c.text, c.text // a worker's name too
		for _, in := range []searchIn{{Words: []string{"look"}}, {Post: new(0)}} {
			if text, err := searchRecords(recs, in, time.UTC); err != nil || strings.Contains(text, c.secret) || !strings.Contains(text, "***") || !strings.Contains(text, " look") {
				t.Errorf("%q: %v %s", c.text, err, text)
			}
		}
		if text, _ := searchRecords(recs, searchIn{Words: []string{c.secret}}, time.UTC); strings.Contains(text, "[0]") {
			t.Errorf("%q found by its letters", c.secret)
		}
	}
	plain := "24a00c26 fixed the token count of login-redirect, PR #12 (https://github.com/o/r/pull/12), a bearer token, トークン: 期限切れ, primary key: customer_id\n" +
		"A token is read once: see 24a00c26\nNODE_ENV=production\nstatus: it's \"done\", the user's password isn't asked for\nThe -----BEGIN line of a private key is kept"
	if text := past(plain)[0].text; text != plain {
		t.Errorf("no key in it: %s", text)
	}
	if text, want := mask("API_TOKEN=ghp_"+strings.Repeat("x7Y", 12)+"\nAWS_SECRET_ACCESS_KEY = zyxw\nTLS_KEY=-----BEGIN PRIVATE KEY-----\nb3Bl\n-----END PRIVATE KEY-----\nNODE_ENV=dev"), "API_TOKEN=***\nAWS_SECRET_ACCESS_KEY = ***\nTLS_KEY=***\nNODE_ENV=dev"; text != want {
		t.Errorf("a .env: got %q, want %q", text, want)
	}
}

// The search tool reads its own Desk's record alone: another Desk's words, of its account or another's, are never
// found, and no input names one. What a compaction cut off is still found.
func TestHeadlessSearchOwnDesk(t *testing.T) {
	log, home := fakeClaudeEnv(t)
	state := t.TempDir()
	var defs []desk.OrchestratorDef
	for name, account := range map[string]string{"h1": ".claude", "h2": ".claude", "h3": ".config/claude/other"} {
		defs = append(defs, desk.OrchestratorDef{Name: name, Env: map[string]string{"FAKECLAUDE_LOG": log, "CLAUDE_CONFIG_DIR": filepath.Join(home, account)}}.In(state))
	}
	b := startBridge(t, desk.Config{StateDir: state, DataDir: state, Orchestrators: defs}, nil, nil)
	t.Cleanup(b.srv.shutdownHeadless)
	search := func(name string, args map[string]any) (string, bool) {
		t.Helper()
		cs, err := mcpClient(t, b.srv.headless[name].mcpURL, bearer(b.srv.headless[name]))
		if err != nil {
			t.Fatal(err)
		}
		res, err := cs.CallTool(context.Background(), &mcp.CallToolParams{Name: "search", Arguments: args})
		if err != nil {
			return err.Error(), true
		}
		return res.Content[0].(*mcp.TextContent).Text, res.IsError
	}
	for _, d := range defs {
		h := &hlBridge{testBridge: b, name: d.Name}
		h.start(t)
		waitUntil(t, 10*time.Second, d.Name+" started", func() bool { return bearer(b.srv.headless[d.Name]) != "" })
		if text, isErr := search(d.Name, map[string]any{"words": []string{"zebra"}}); isErr || strings.Contains(text, "zebra of") {
			t.Errorf("%s with no record yet: %s", d.Name, text)
		}
		for _, m := range [][2]string{{"zebra of " + d.Name, "zebra of"}, {"/compact", "compact_boundary"}} { // sent, then in its record
			h.send(t, m[0])
			waitUntil(t, 10*time.Second, d.Name+"'s "+m[1], func() bool {
				file, _ := os.ReadFile(b.srv.headless[d.Name].transcriptFile())
				return strings.Contains(string(file), m[1])
			})
		}
	}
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
