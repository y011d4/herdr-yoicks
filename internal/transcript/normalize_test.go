package transcript

import (
	"encoding/json"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/y011d4/herdr-yoicks/internal/model"
)

type obj = map[string]any

// jsonLine is one JSONL line as the transcript format stores it.
func jsonLine(v any) string {
	b, _ := json.Marshal(v) // plain maps and strings: never fails
	return string(b)
}

// show is items as the bridge sends them, less the fields at their defaults (false, null).
func show(t *testing.T, items []model.TimelineItem) string {
	t.Helper()
	b, err := json.Marshal(items)
	if err != nil {
		t.Fatal(err)
	}
	s := string(b)
	for _, d := range []string{`,"ts":null`, `,"sidechain":false`, `,"truncated":false`, `,"isError":false`, `,"todos":null,"ask":null`} {
		s = strings.ReplaceAll(s, d, "")
	}
	return s
}

const (
	said    = "CAQSIQoRCBQYAjgBQgluYXJyYXRpb24SDAABAgMEBQYHCAkKCxoC//8=" // signatures shaped like the API's: field 2 → 1 → 8 the tag, a nonce, a trailing field
	thought = "CAQSIAoQCBQYAjgBQgh0aGlua2luZxIMAAECAwQFBgcICQoLGgL//w=="
)

// Lines as Claude Code writes them (2.1.322 / 2.1.332, scrubbed), several to a case where they go together.
func TestNormalizeLine(t *testing.T) {
	ms := func(y int, mo time.Month, d, h, mi, s int) string {
		return strconv.FormatInt(time.Date(y, mo, d, h, mi, s, 0, time.UTC).UnixMilli(), 10)
	}
	t1, t2 := ms(2026, 7, 15, 0, 0, 0), ms(2026, 11, 23, 11, 52, 30)
	img := func(mt, data string) obj {
		return obj{"type": "image", "source": obj{"type": "base64", "media_type": mt, "data": data}}
	}
	user := func(content ...any) string {
		return jsonLine(obj{"type": "user", "message": obj{"role": "user", "content": content}})
	}
	assistant := func(model string, content ...any) string {
		return jsonLine(obj{"type": "assistant", "message": obj{"model": model, "role": "assistant", "content": content}})
	}
	queued := func(prompt any, kind string) string {
		a := obj{"type": "queued_command", "prompt": prompt, "commandMode": "prompt", "origin": obj{"kind": kind}}
		return jsonLine(obj{"type": "attachment", "isSidechain": false, "timestamp": "2026-11-23T11:52:30.000Z", "attachment": a})
	}
	long := strings.Repeat("x", 20_000)
	lines := func(ls ...string) string { return strings.Join(ls, "\n") }
	for _, c := range []struct{ name, lines, want string }{
		// a user's turn
		{"words, with their time", `{"type":"user","timestamp":"2026-07-15T00:00:00.000Z","message":{"role":"user","content":"hello there"}}`,
			`[{"kind":"user","text":"hello there","ts":` + t1 + `}]`},
		{"an unreadable time", `{"type":"user","timestamp":"July 15","message":{"content":"x"}}`, `[{"kind":"user","text":"x"}]`},
		{"blank words", `{"type":"user","message":{"role":"user","content":"   "}}`, `[]`},
		{"trimmed as String.prototype.trim: U+FEFF, not U+0085", `{"type":"user","message":{"content":"\ufeff hi \u0085"}}`,
			`[{"kind":"user","text":"hi ` + "\u0085" + `"}]`},
		{"a tool's result", `{"type":"user","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"tu_123","content":"ok output","is_error":false}]}}`,
			`[{"kind":"tool_result","forId":"tu_123","text":"ok output"}]`},
		{"a result's blocks as text, an error flagged", `{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"t","content":[{"type":"text","text":"a"},{"type":"image"},{"type":"text","text":"b"}],"is_error":true}]}}`,
			`[{"kind":"tool_result","forId":"t","text":"a[image]b","isError":true}]`},
		{"a result's tool_use_id \"\" is one, a missing one null", `{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":""},{"type":"tool_result"}]}}`,
			`[{"kind":"tool_result","forId":"","text":""},{"kind":"tool_result","forId":null,"text":""}]`},
		{"images with the last words, as data: URLs, either order", lines(
			user(obj{"type": "text", "text": "what is it?\n[Image #1]"}, img("image/png", "iVBORw0KGgo=")),
			user(img("image/png", "iVBORw0KGgo="), obj{"type": "text", "text": "what is it?"})),
			`[{"kind":"user","text":"what is it?\n[Image #1]","images":["data:image/png;base64,iVBORw0KGgo="]},` +
				`{"kind":"user","text":"what is it?","images":["data:image/png;base64,iVBORw0KGgo="]}]`},
		{"images alone, an odd one left out", lines(
			user(img("image/jpeg", "/9j/4A=="), img("image/svg+xml", "PHN2Zz4="), img("image/png", `x" onerror="y`), img("image/gif", ""),
				obj{"type": "image", "source": obj{"type": "url", "media_type": "image/png", "url": "https://a.b/c.png"}}),
			user(img("text/html", "PGI+"))),
			`[{"kind":"user","text":"","images":["data:image/jpeg;base64,/9j/4A=="]}]`},
		{"the uuid of a turn, the source_uuid of a queued command", lines(
			`{"type":"user","uuid":"aaaaaaaa-1111-4111-8111-111111111111","message":{"role":"user","content":"first"}}`,
			`{"type":"attachment","uuid":"ffffffff-0000-4000-8000-000000000000","attachment":{"type":"queued_command","prompt":[{"type":"text","text":"second"}],"source_uuid":"bbbbbbbb-2222-4222-8222-222222222222"}}`,
			`{"type":"user","uuid":"cccccccc-3333-4333-8333-333333333333","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"t1","content":"ok"}]}}`),
			`[{"kind":"user","text":"first","id":"aaaaaaaa-1111-4111-8111-111111111111"},` +
				`{"kind":"user","text":"second","id":"bbbbbbbb-2222-4222-8222-222222222222"},{"kind":"tool_result","forId":"t1","text":"ok"}]`},
		{"the line of an interrupted turn, as written", user(obj{"type": "text", "text": "[Request interrupted by user]"}),
			`[{"kind":"user","text":"[Request interrupted by user]"}]`},
		// a message sent while the agent worked, taken in mid-turn: only an attachment records it
		{"a queued command of the user's", queued("Also, reply with just the word TWO.", "human"),
			`[{"kind":"user","text":"Also, reply with just the word TWO.","ts":` + t2 + `}]`},
		{"a queued command's text blocks", queued([]any{obj{"type": "text", "text": "look at this"}, obj{"type": "image", "source": obj{"type": "base64", "data": "x"}}}, "human"),
			`[{"kind":"user","text":"look at this","ts":` + t2 + `}]`},
		{"a queued command with no origin (claude -p)", `{"type":"attachment","attachment":{"type":"queued_command","prompt":"and then this","commandMode":"prompt"}}`,
			`[{"kind":"user","text":"and then this"}]`},
		{"queued commands not the user's, other attachments", lines(
			queued("<task-notification>done</task-notification>", "task-notification"), queued("message from another agent", "peer"),
			`{"type":"attachment","attachment":{"type":"skill_listing","content":"x"}}`, `{"type":"attachment"}`), `[]`},
		// the assistant's turn
		{"thinking, words and a tool call, in order", `{"type":"assistant","message":{"role":"assistant","content":[` +
			`{"type":"thinking","thinking":"hmm"},{"type":"text","text":"done"},{"type":"tool_use","id":"tu_1","name":"Bash","input":{"command":"ls -la\nsecond line"}}]}}`,
			`[{"kind":"thinking","text":"hmm"},{"kind":"assistant","text":"done"},{"kind":"tool_use","id":"tu_1","name":"Bash","summary":"ls -la"}]`},
		{"TodoWrite's items", `{"type":"assistant","message":{"role":"assistant","content":[{"type":"tool_use","id":"x","name":"TodoWrite","input":{"todos":[{"content":"a","status":"completed"},{"content":"b","status":"in_progress"}]}}]}}`,
			`[{"kind":"tool_use","id":"x","name":"TodoWrite","summary":"2 items","todos":[{"content":"a","status":"completed"},{"content":"b","status":"in_progress"}],"ask":null}]`},
		{"AskUserQuestion's questions", `{"type":"assistant","message":{"content":[{"type":"tool_use","id":"q","name":"AskUserQuestion","input":{"questions":[` +
			`{"question":"Which?","header":"Pick","multiSelect":true,"options":[{"label":"a","description":"A","preview":"pa"},{"label":"b"}]},{"header":"Next"}]}}]}}`,
			`[{"kind":"tool_use","id":"q","name":"AskUserQuestion","summary":"Which?","todos":null,"ask":[{"question":"Which?","header":"Pick","multiSelect":true,` +
				`"options":[{"label":"a","description":"A","preview":"pa"},{"label":"b","description":""}]},{"question":"","header":"Next","multiSelect":false,"options":[]}]}]`},
		{"thinking past its cap, cut and marked", assistant("m", obj{"type": "thinking", "thinking": long}),
			`[{"kind":"thinking","text":"` + long[:8_000] + `","truncated":true}]`},
		{"thinking its signature tags as narration: the reply, whole", assistant("m", obj{"type": "thinking", "thinking": long, "signature": said}),
			`[{"kind":"assistant","text":"` + long + `"}]`},
		{"a signature with no thinking, beside words", `{"type":"assistant","message":{"role":"assistant","content":[{"type":"thinking","thinking":"","signature":"redacted-sig"},{"type":"text","text":"answer"}]}}`,
			`[{"kind":"assistant","text":"answer"}]`},
		{"a resume's synthetic filler hidden, another synthetic line not", lines(
			assistant("<synthetic>", obj{"type": "text", "text": "No response requested."}), assistant("<synthetic>", obj{"type": "text", "text": "API Error: Connection lost"})),
			`[{"kind":"assistant","text":"API Error: Connection lost"}]`},
		{"a reply the safeguards stopped, by its marks; not another API error, whatever its words, nor one they only interrupted", lines(
			`{"type":"assistant","error":"invalid_request","isApiErrorMessage":true,"message":{"role":"assistant","model":"<synthetic>","stop_reason":"refusal","content":[{"type":"text","text":"API Error: flagged"}]}}`,
			`{"type":"assistant","error":"server_error","isApiErrorMessage":true,"message":{"role":"assistant","model":"<synthetic>","stop_reason":"stop_sequence","content":[{"type":"text","text":"API Error: 529, says a safeguards flagged page"}]}}`,
			`{"type":"assistant","message":{"role":"assistant","model":"m","stop_reason":"refusal","content":[{"type":"text","text":"The first half"}]}}`),
			`[{"kind":"assistant","text":"API Error: flagged","refused":true},{"kind":"assistant","text":"API Error: 529, says a safeguards flagged page"},{"kind":"assistant","text":"The first half"}]`},
		{"a sidechain's", `{"type":"assistant","isSidechain":true,"message":{"role":"assistant","content":[{"type":"text","text":"sub"}]}}`,
			`[{"kind":"assistant","text":"sub","sidechain":true}]`},
		// the rest
		{"meta, system, summary and snapshot lines", lines(`{"type":"user","isMeta":true,"message":{"role":"user","content":"ctx"}}`,
			`{"type":"system","content":"hook"}`, `{"type":"summary","summary":"s"}`, `{"type":"file-history-snapshot","snapshot":{}}`), `[]`},
		{"a compaction: a notice at its boundary, never its summary", lines(
			`{"type":"system","subtype":"compact_boundary","content":"Conversation compacted","isMeta":false,"level":"info","uuid":"1af2d5c1-da87-4500-9b24-04b63a5b8369","compactMetadata":{"trigger":"manual","preTokens":10397,"durationMs":7512,"postTokens":3059},"timestamp":"2026-07-15T00:00:00.000Z"}`,
			`{"type":"user","isCompactSummary":true,"isVisibleInTranscriptOnly":true,"message":{"role":"user","content":"This session is being continued from a previous conversation that ran out of context. Summary: …"}}`,
			`{"type":"system","subtype":"compact_boundary","content":"Conversation compacted","compactMetadata":{"trigger":"auto","preTokens":180000,"postTokens":9000}}`),
			`[{"kind":"user","text":"[yoicks] compacted","id":"1af2d5c1-da87-4500-9b24-04b63a5b8369","ts":` + t1 + `},{"kind":"user","text":"[yoicks] compacted automatically"}]`},
		{"a failed compaction with why, never another local command's output", lines(
			`{"type":"system","subtype":"local_command","content":"<local-command-stdout>Not enough messages to compact.</local-command-stdout>","level":"info","commandRun":{"command":"compact","args":""},"uuid":"2832c2b7-a088-414f-9cfc-6a49083237db","timestamp":"2026-07-15T00:00:00.000Z"}`,
			`{"type":"system","subtype":"local_command","content":"<local-command-stdout>Compaction canceled.</local-command-stdout>","level":"info","uuid":"3b41e62f-26fb-456f-989f-42da1504b60d"}`,
			`{"type":"system","subtype":"local_command","content":"<local-command-stdout>Kept model as Opus</local-command-stdout>","commandRun":{"command":"model","args":""},"uuid":"u3"}`,
			`{"type":"system","subtype":"local_command","content":"<local-command-stdout>Resume cancelled</local-command-stdout>","uuid":"u4"}`,
			`{"type":"system","subtype":"local_command","content":"<command-name>/model</command-name>","uuid":"u5"}`,
			`{"type":"system","subtype":"local_command","content":"<local-command-stdout>Set idleCompaction to false</local-command-stdout>","uuid":"u7"}`,
			`{"type":"system","subtype":"local_command","content":"<local-command-stdout>\u001b[2mCompacted (ctrl+o to see full summary)\u001b[22m</local-command-stdout>","commandRun":{"command":"compact","args":""},"uuid":"u8"}`,
			`{"type":"system","subtype":"local_command","content":"<local-command-stdout></local-command-stdout>","commandRun":{"command":"compact","args":""},"uuid":"u6"}`),
			`[{"kind":"user","text":"[yoicks] compaction failed: Not enough messages to compact.","id":"2832c2b7-a088-414f-9cfc-6a49083237db","ts":` + t1 + `},` +
				`{"kind":"user","text":"[yoicks] compaction failed: Compaction canceled.","id":"3b41e62f-26fb-456f-989f-42da1504b60d"},` +
				`{"kind":"user","text":"[yoicks] compaction failed","id":"u6"}]`},
		{"not JSON, or not an object", lines("not json{", "null", "123", `"a string"`, "[1,2,3]", "true"), `[]`},
	} {
		if got := show(t, normalizeLines(c.lines)); got != c.want {
			t.Errorf("%s:\n got %s\nwant %s", c.name, got, c.want)
		}
	}
}

func TestNarration(t *testing.T) {
	for sig, want := range map[string]bool{
		said:                         true,
		strings.TrimRight(said, "="): true, // unpadded, as atob takes it
		thought:                      false,
		"CAQSIQoRCBQYAjgBQgluYXJyYXRpb24SDAABAg==": false, // cut short: doesn't parse whole
		"CAQSAw8AAA==": false, // a wire type protobuf doesn't have
		"not base64!":  false,
		"":             false,
	} {
		if got := Narration(sig); got != want {
			t.Errorf("Narration(%q) = %v", sig, got)
		}
	}
}

func TestSummarizeToolInput(t *testing.T) {
	for _, c := range []struct{ name, input, want string }{
		{"Bash", `"not an object"`, ""},
		{"Read", `{"file_path":"/a/b.ts"}`, "/a/b.ts"},
		{"Grep", `{"pattern":"foo","path":"src"}`, "foo in src"},
		{"Grep", `{"pattern":"p","path":0}`, "p"}, // JavaScript truthiness
		{"Grep", `{"pattern":"p","path":5}`, "p in "},
		{"Task", `{"subagent_type":"Explore","description":"find x"}`, "Explore: find x"},
		{"Task", `{"description":"d"}`, "d"},
		{"WebSearch", `{"query":"q"}`, "q"},
		// whatever the key order: the Desk's notice of it parses `<name>: ` (transcript.ts's conversationItems)
		{"mcp__yoicks__agent_prompt", `{"text":"\n  Also add a test\nand more","name":"w-a"}`, "w-a: Also add a test"},
		// any other tool: its first string, else its keys, in Object.values' order (array-index keys first)
		{"Mystery", `{"note":"hello","n":3}`, "hello"},
		{"Skill", `{"skill":"review","args":"x"}`, "review"},
		{"Mystery", `{"b":1,"2":1,"a":1,"01":1,"1":1}`, "1, 2, b, a, 01"},
		{"Mystery", `["", "second"]`, "second"},
		{"Mystery", `[1, 2]`, "0, 1"},
		// cut at 200 UTF-16 units: 199 'x' + an emoji is 201, and the emoji isn't split
		{"Bash", `{"command":"` + strings.Repeat("x", 199) + `😀"}`, strings.Repeat("x", 199) + "…"},
	} {
		input, _ := jsonParse(c.input)
		if got := summarizeToolInput(c.name, input); got != c.want {
			t.Errorf("%s %s: got %q, want %q", c.name, c.input, got, c.want)
		}
	}
}

// What JSON.parse throws on fails; the rest of the parse is every other test's.
func TestJSONParse(t *testing.T) {
	for _, s := range []string{`{"a":1,}`, `{"a" 1}`, `[1 2]`, `{} {}`, `{}x`, `{"a":"` + "\x01" + `"}`, ``, strings.Repeat("[", 10_002)} {
		if _, ok := jsonParse(s); ok {
			t.Errorf("jsonParse(%.20q) should fail", s)
		}
	}
	if o, ok := jsonParse(`{"a":1,"a":2,"b":1e400}`); !ok || strings.Join(o.(*jsObject).keys, ",") != "a,b" || o.(*jsObject).vals["a"] != json.Number("2") {
		t.Errorf("a duplicate key keeps its place, the last value: %+v", o)
	}
}

func TestAskQuestions(t *testing.T) {
	got, _ := json.Marshal(AskQuestions(`{"questions":[{"question":"Q?","options":[{"label":"a"}]}]}`))
	if string(got) != `[{"question":"Q?","header":"","multiSelect":false,"options":[{"label":"a","description":""}]}]` {
		t.Errorf("got %s", got)
	}
	if q := AskQuestions(`not json`); q != nil {
		t.Errorf("not JSON: %+v", q)
	}
}

// The stream model passes encoding/json's values, not jsonParse's.
func TestToolResultText(t *testing.T) {
	var content any
	if err := json.Unmarshal([]byte(`[{"type":"text","text":"boom"},{"type":"image"}]`), &content); err != nil {
		t.Fatal(err)
	}
	if got := ToolResultText(content); got != "boom[image]" {
		t.Errorf("got %q", got)
	}
}
