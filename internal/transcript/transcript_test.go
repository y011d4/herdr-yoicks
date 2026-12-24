package transcript

import (
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"

	"github.com/y011d4/herdr-yoicks/internal/model"
)

// userLine is one JSONL line, a user turn with the given text.
func userLine(text string) string {
	return jsonLine(obj{"type": "user", "message": obj{"role": "user", "content": text}})
}

// texts is the items' texts, each cut at its first "-" (numberedLines' number), "|"-joined.
func texts(items []model.TimelineItem) string {
	var out []string
	for _, i := range items {
		n, _, _ := strings.Cut(i.Text, "-")
		out = append(out, n)
	}
	return strings.Join(out, "|")
}

// numberedLines is n user lines `<i>-<1000 x>`, newline-terminated: past TailMaxBytes from 2,100 lines on.
func numberedLines(n int) string {
	filler := strings.Repeat("x", 1000)
	var b strings.Builder
	for i := range n {
		b.WriteString(userLine(strconv.Itoa(i) + "-" + filler))
		b.WriteByte('\n')
	}
	return b.String()
}

// numbers is from…to-1 as texts gives them.
func numbers(from, to int) string {
	var out []string
	for i := from; i < to; i++ {
		out = append(out, strconv.Itoa(i))
	}
	return strings.Join(out, "|")
}

func write(t *testing.T, path, data string) string {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(data), 0o644); err != nil {
		t.Fatal(err)
	}
	return path
}

func TestSlug(t *testing.T) {
	for cwd, want := range map[string]string{"/home/u/src/github.com/o/r-plugin": "-home-u-src-github-com-o-r-plugin", "/a/B_c.d": "-a-B-c-d"} {
		if got := Slug(cwd); got != want {
			t.Errorf("Slug(%q) = %q", cwd, got)
		}
	}
}

func TestResolve(t *testing.T) {
	defer func(h string) { Home = h }(Home)
	Home = t.TempDir()
	root, outside := t.TempDir(), t.TempDir()
	proj := filepath.Join(root, Slug("/w/proj"))
	real := write(t, filepath.Join(proj, "sessone.jsonl"), "{}\n")
	moved := write(t, filepath.Join(root, "-w-launched", "sessmoved.jsonl"), "{}\n")
	other := write(t, filepath.Join(Home, ".config", "claude", "acct", "projects", Slug("/w/proj"), "sessacct.jsonl"), "{}\n")
	def := write(t, filepath.Join(Home, ".claude", "projects", Slug("/w/proj"), "sessdefault.jsonl"), "{}\n")
	for _, err := range []error{
		os.Symlink(real, filepath.Join(proj, "sessin.jsonl")),
		os.Symlink(write(t, filepath.Join(outside, "secret.jsonl"), "{}\n"), filepath.Join(proj, "sessout.jsonl")),
		os.MkdirAll(filepath.Join(proj, "sessdir.jsonl"), 0o755),
		os.MkdirAll(filepath.Join(Home, ".config", "claude", "noprojects"), 0o755),
	} {
		if err != nil {
			t.Fatal(err)
		}
	}
	realOf := func(p string) string { r, _ := filepath.EvalSymlinks(p); return r }
	for _, c := range []struct{ name, session, cwd, want string }{
		{"a file under the cwd's slug", "sessone", "/w/proj", realOf(real)},
		{"a symlink to a file under the root", "sessin", "/w/proj", realOf(real)},
		{"a symlink out of the root", "sessout", "/w/proj", ""},
		{"a dir, not a file", "sessdir", "/w/proj", ""},
		{"launched elsewhere: found by its id", "sessmoved", "/w/proj", realOf(moved)},
		{"no cwd: found by its id", "sessmoved", "", realOf(moved)},
		{"under another account's root, not given", "sessacct", "/w/proj", ""},
		{"under the default root, not given", "sessdefault", "/w/proj", ""},
		{"not a session id", "../proj/sessone", "/w/proj", ""},
		{"none", "", "/w/proj", ""},
		{"not there", "sessnone", "/w/proj", ""},
	} {
		if got := Resolve(c.session, c.cwd, []string{root, root + "/"}); got != c.want {
			t.Errorf("%s: got %q, want %q", c.name, got, c.want)
		}
	}
	// the default roots, given: ~/.claude/projects and each ~/.config/claude/<name>/projects
	for session, want := range map[string]string{"sessdefault": realOf(def), "sessacct": realOf(other), "sessone": ""} {
		if got := Resolve(session, "/w/proj", DefaultRoots()); got != want {
			t.Errorf("DefaultRoots, %s: got %q, want %q", session, got, want)
		}
	}
}

func TestReadTail(t *testing.T) {
	dir := t.TempDir()
	done := userLine("done") + "\n"
	var ten []string
	for i := range 10 {
		ten = append(ten, userLine("m"+strconv.Itoa(i)))
	}
	// the window's first byte starts a line: that line is whole
	atCap := userLine("before") + "\n" + userLine("w-"+strings.Repeat("x", TailMaxBytes-1-len(userLine("w-")))) + "\n"
	for i, c := range []struct {
		name, content string
		max           int
		want          string
		truncated     bool
		cursor        int // -1: the file's end
	}{
		{"whole lines", userLine("one") + "\n" + userLine("two") + "\n", 300, "one|two", false, -1},
		{"an empty file", "", 300, "", false, 0},
		{"a partial last line left for later", done + userLine("incomplete"), 300, "done", false, len(done)},
		{"a cut multi-byte char left for later, the cursor byte-exact", done + "\xe2\x98", 300, "done", false, len(done)},
		{"the last max items", strings.Join(ten, "\n") + "\n", 3, "m7|m8|m9", true, -1},
		{"past the byte cap, the newest lines", numberedLines(2400), 300, numbers(2100, 2400), true, -1},
		{"past the byte cap, the window starting on a line", atCap, 300, "w", true, -1},
	} {
		tail := ReadTail(write(t, filepath.Join(dir, strconv.Itoa(i)), c.content), c.max)
		if c.cursor < 0 {
			c.cursor = len(c.content)
		}
		if got := texts(tail.Items); got != c.want || tail.Truncated != c.truncated || tail.Cursor != int64(c.cursor) {
			t.Errorf("%s: %.40q truncated %v cursor %d, want %.40q %v %d", c.name, got, tail.Truncated, tail.Cursor, c.want, c.truncated, c.cursor)
		}
	}
	if tail := ReadTail(filepath.Join(dir, "missing"), 300); tail.Items == nil || len(tail.Items) != 0 || tail.Cursor != 0 {
		t.Errorf("a missing file: %+v", tail)
	}
}

func TestReadFrom(t *testing.T) {
	dir := t.TempDir()
	first := userLine("first") + "\n"
	cafe := userLine("café ☕ 日本語") + "\n"
	meta := jsonLine(obj{"type": "system", "content": strings.Repeat("x", 500)}) + "\n"
	for i, c := range []struct {
		name, content string
		after         int // -1: the file's end
		want          string
		reset         bool
		cursor        int // -1: the file's end
	}{
		{"nothing new", cafe, -1, "", false, -1},
		{"the lines after the cursor, multi-byte", cafe + userLine("二行目 🎉") + "\n", len(cafe), "二行目 🎉", false, -1},
		{"a partial last line left for later", first + userLine("incomplete"), 0, "first", false, len(first)},
		{"only a partial line after the cursor", first + userLine("incomplete"), len(first), "", false, len(first)},
		{"far behind: the tail, as a reset", numberedLines(2400), 0, numbers(2100, 2400), true, -1},
		{"far behind, one unterminated line past the cap: no progress", first + strings.Repeat("y", 2_300_000), len(first), "", false, len(first)},
		{"far behind, that line ended and one after it", first + strings.Repeat("y", 2_300_000) + "\n" + userLine("next") + "\n", len(first), "next", true, -1},
		{"far behind, one ended line past the cap: to the end, no reset", first + strings.Repeat("z", 2_300_000) + "\n", len(first), "", false, -1},
		{"far behind, lines that show nothing: to the end, no reset", first + strings.Repeat(meta, 2_300_000/len(meta)+1), len(first), "", false, -1},
	} {
		if c.after < 0 {
			c.after = len(c.content)
		}
		if c.cursor < 0 {
			c.cursor = len(c.content)
		}
		ch := ReadFrom(write(t, filepath.Join(dir, strconv.Itoa(i)), c.content), int64(c.after), 300)
		if got := texts(ch.Items); got != c.want || ch.Reset != c.reset || ch.Cursor != int64(c.cursor) {
			t.Errorf("%s: %.40q reset %v cursor %d, want %.40q %v %d", c.name, got, ch.Reset, ch.Cursor, c.want, c.reset, c.cursor)
		}
	}
	// never an empty reset, which would clear the client's log, nor a rewound cursor
	if ch := ReadFrom(filepath.Join(dir, "missing"), 12345, 300); ch.Reset || ch.Cursor != 12345 || ch.Items == nil || len(ch.Items) != 0 {
		t.Errorf("a missing file: %+v", ch)
	}
}

// The lines Claude Code took out of a session stay in its file: they are left out by their own uuid (not another's that
// names it, a child's parentUuid or a queued_command's), and still move the cursor.
func TestRemovedLines(t *testing.T) {
	line := func(uuid, text string) string {
		return jsonLine(obj{"type": "user", "uuid": uuid, "parentUuid": "m", "message": obj{"role": "user", "content": text}}) + "\n"
	}
	first := line("a", "first")
	body := first + line("m", "taken back") + line("i", "[Request interrupted by user]") + line("b", `next, about "uuid":"m"`)
	file := write(t, filepath.Join(t.TempDir(), "s"), body)
	if tail := ReadTail(file, 300, "m", "i"); texts(tail.Items) != `first|next, about "uuid":"m"` || tail.Cursor != int64(len(body)) {
		t.Errorf("the tail: %s, cursor %d", texts(tail.Items), tail.Cursor)
	}
	if ch := ReadFrom(file, int64(len(first)), 300, "m", "i"); texts(ch.Items) != `next, about "uuid":"m"` || ch.Cursor != int64(len(body)) || ch.Reset {
		t.Errorf("read on: %+v", ch)
	}
}

func TestFindLastItem(t *testing.T) {
	dir := t.TempDir()
	filler := func(n int) string {
		return strings.Repeat(jsonLine(obj{"type": "assistant", "message": obj{"content": []any{obj{"type": "text", "text": strings.Repeat("x", 500)}}}})+"\n", n)
	}
	isUser := func(i model.TimelineItem) bool { return i.Kind == "user" }
	// as Claude Code writes it: no "user" anywhere in the raw line
	queued := `{"type":"attachment","isSidechain":false,"attachment":{"type":"queued_command","prompt":"also do this","commandMode":"prompt","origin":{"kind":"human"}}}`
	atLimit := userLine("at the limit") + "\n" + filler(10)
	for i, c := range []struct {
		name, content string
		pred          func(model.TimelineItem) bool
		max           int64
		want          string // "": none
	}{
		{"the newest, across 1 MiB chunks, multi-byte", userLine("older") + "\n" + userLine("本当の依頼 ✓") + "\n" + filler(5000), isUser, FindLastItemMaxBytes, "本当の依頼 ✓"},
		{"a message sent mid-turn", userLine("first request") + "\n" + queued + "\n" + filler(5000), isUser, FindLastItemMaxBytes, "also do this"},
		{"past maxBytes", userLine("far back") + "\n" + filler(3000), isUser, 512 * 1024, ""},
		{"a line starting right at maxBytes", userLine("before") + "\n" + atLimit, isUser, int64(len(atLimit)), "at the limit"},
		{"no match", userLine("u") + "\n", func(i model.TimelineItem) bool { return i.Kind == "thinking" }, FindLastItemMaxBytes, ""},
	} {
		got := ""
		if hit := FindLastItem(write(t, filepath.Join(dir, strconv.Itoa(i)), c.content), c.pred, c.max); hit != nil {
			got = hit.Text
		}
		if got != c.want {
			t.Errorf("%s: got %q, want %q", c.name, got, c.want)
		}
	}
	if hit := FindLastItem(filepath.Join(dir, "missing"), isUser, FindLastItemMaxBytes); hit != nil {
		t.Errorf("a missing file: %+v", hit)
	}
}

func TestLastReply(t *testing.T) {
	dir := t.TempDir()
	reply := func(model, version string, sidechain bool) string {
		return jsonLine(obj{"type": "assistant", "isSidechain": sidechain, "version": version, "message": obj{"model": model, "role": "assistant", "content": []any{}}}) + "\n"
	}
	for i, c := range []struct{ content, want string }{
		{"", " "}, // a fresh session
		// opus, then /model sonnet and its reply (on an updated Claude Code, resumed), then a subagent on haiku, an API error,
		// 1.2 MiB of a tool's output
		{reply("claude-opus-5-5", "2.1.340", false) + userLine("/model sonnet") + "\n" + reply("claude-sonnet-5-5", "2.1.341", false) +
			reply("claude-haiku-5-5", "2.1.342", true) + reply("<synthetic>", "2.1.342", false) + `{"type":"assistant"` + "\n" + userLine(strings.Repeat("o", 1200*1024)) + "\n", "claude-sonnet-5-5 2.1.341"},
	} {
		if m, v := LastReply(write(t, filepath.Join(dir, strconv.Itoa(i)), c.content)); m+" "+v != c.want {
			t.Errorf("%d: got %q %q, want %q", i, m, v, c.want)
		}
	}
	if m, v := LastReply(filepath.Join(dir, "missing")); m+v != "" {
		t.Errorf("a missing file: %q %q", m, v)
	}
}
