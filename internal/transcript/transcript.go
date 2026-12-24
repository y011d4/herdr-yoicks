// Package transcript reads Claude Code's JSONL session transcripts for the chat view: where a session's file is
// (Resolve), its recent tail and what was appended since (ReadTail, ReadFrom), and each line as TimelineItems
// (NormalizeLine, pure).
//
// Reads are confined to the projects roots a caller passes: an account's own (CLAUDE_CONFIG_DIR/projects) for a caller
// confined to one, DefaultRoots for the web UI. The session id comes from herdr (pane.agent_session.value) and the cwd from the pane, never
// from a client, so a client can't steer these reads; the containment checks are defence in depth.
package transcript

import (
	"bytes"
	"encoding/json"
	"io"
	"os"
	"os/user"
	"path/filepath"
	"regexp"
	"slices"
	"strings"

	"github.com/y011d4/herdr-yoicks/internal/model"
)

// Home is the home dir the projects roots hang off, read once at startup (HOME, else the passwd entry). Tests repoint
// it.
var Home = func() string {
	if h, err := os.UserHomeDir(); err == nil {
		return h
	}
	if u, err := user.Current(); err == nil {
		return u.HomeDir
	}
	return ""
}()

// TailMaxBytes caps the initial or reset read, so a transcript of many MB can't stall or exhaust memory: the chat view
// needs only the recent tail.
const TailMaxBytes = 2 * 1024 * 1024

// FindLastItemMaxBytes is how far back FindLastItem normally looks.
const FindLastItemMaxBytes = 64 * 1024 * 1024

func absPath(p string) string {
	if a, err := filepath.Abs(p); err == nil {
		return a
	}
	return filepath.Clean(p)
}

// DefaultRoots is the default root plus any ~/.config/claude/<name>/projects (other CLAUDE_CONFIG_DIRs), looked up
// at each call so a new config dir is picked up live: every account's, for a caller confined to none (the web UI).
func DefaultRoots() []string {
	roots := []string{absPath(filepath.Join(Home, ".claude", "projects"))}
	base := absPath(filepath.Join(Home, ".config", "claude"))
	entries, _ := os.ReadDir(base)
	for _, e := range entries {
		p := absPath(filepath.Join(base, e.Name(), "projects"))
		if _, err := os.Stat(p); err == nil {
			roots = append(roots, p)
		}
	}
	return roots
}

// A session id must be a bare file stem (a UUID in practice): no path separators or dots, so it can't escape a
// project directory.
var sessionIDRe = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9-]*$`)

// IsSessionID is whether s can name a session's transcript file.
func IsSessionID(s string) bool { return sessionIDRe.MatchString(s) }

// Slug is Claude Code's per-project directory name for the cwd it was launched in: '/', '.', '_' replaced with '-'
// (letter case preserved).
func Slug(cwd string) string {
	return strings.Map(func(r rune) rune {
		if r == '/' || r == '.' || r == '_' {
			return '-'
		}
		return r
	}, cwd)
}

func containedIn(p, root string) string {
	abs := absPath(p)
	if abs == root || strings.HasPrefix(abs, root+string(filepath.Separator)) {
		return abs
	}
	return ""
}

// safeRealFile is candidate's real path when it is a regular file still under root once symlinks are resolved on
// both, else "". containedIn can't see through a symlink, and opening follows links: a `<root>/<slug>/<uuid>.jsonl`
// that is a symlink to a file outside the roots would otherwise be tailed.
func safeRealFile(candidate, root string) string {
	realRoot, err := filepath.EvalSymlinks(root)
	if err != nil {
		return ""
	}
	real, err := filepath.EvalSymlinks(candidate)
	if err != nil {
		return ""
	}
	if real != realRoot && !strings.HasPrefix(real, realRoot+string(filepath.Separator)) {
		return ""
	}
	if st, err := os.Stat(real); err != nil || !st.Mode().IsRegular() {
		return ""
	}
	return real
}

// Resolve is the transcript file of a claude session (sessionID: herdr's agent_session.value; cwd: the pane's), an
// absolute path under one of given (in its order) and no other root, or "" when it isn't there (a remote or
// containerized claude, or another account's session).
func Resolve(sessionID, cwd string, given []string) string {
	if sessionID == "" || !IsSessionID(sessionID) {
		return ""
	}
	fileName := sessionID + ".jsonl"
	seen := map[string]bool{}
	var roots []string
	for _, r := range given {
		r = absPath(r)
		if !seen[r] {
			seen[r] = true
			roots = append(roots, r)
		}
	}

	// the pane's cwd's slug first: right when claude was launched where the pane still is
	if cwd != "" {
		slug := Slug(cwd)
		for _, root := range roots {
			if direct := containedIn(filepath.Join(root, slug, fileName), root); direct != "" {
				if safe := safeRealFile(direct, root); safe != "" {
					return safe
				}
			}
		}
	}

	// claude's launch cwd can differ from the pane's foreground_cwd: scan every project dir for the session id, which
	// is unique
	for _, root := range roots {
		dirs, err := os.ReadDir(root)
		if err != nil {
			continue
		}
		for _, d := range dirs {
			if cand := containedIn(filepath.Join(root, d.Name(), fileName), root); cand != "" {
				if safe := safeRealFile(cand, root); safe != "" {
					return safe
				}
			}
		}
	}
	return ""
}

type Chunk struct {
	Items []model.TimelineItem // never nil
	// byte offset just past the last complete line consumed
	Cursor int64
	// true when the cursor was too far behind: Items are a rebuilt tail to replace, not append (the caller must
	// forward reset to the client)
	Reset bool
}

// normalizeLines normalizes the newline-separated lines of text (never nil), but those whose uuid is in removed: what
// Claude Code took out of the session (rewind_conversation) stays in its file, nothing there marking it.
func normalizeLines(text string, removed ...string) []model.TimelineItem {
	items := []model.TimelineItem{}
	for _, l := range strings.Split(text, "\n") {
		if l != "" && (len(removed) == 0 || !slices.Contains(removed, lineUUID(l))) {
			items = append(items, NormalizeLine(l)...)
		}
	}
	return items
}

// lineUUID is a line's own uuid ("" for one without).
func lineUUID(line string) string {
	var l struct {
		UUID string `json:"uuid"`
	}
	json.Unmarshal([]byte(line), &l)
	return l.UUID
}

// readAt reads len(buf) bytes at off: a short read at EOF is not an error.
func readAt(f *os.File, buf []byte, off int64) (int, error) {
	n, err := f.ReadAt(buf, off)
	if err == io.EOF {
		err = nil
	}
	return n, err
}

// atLineStart is whether off begins a line of f: the file's start, or right after a newline.
func atLineStart(f *os.File, off int64) bool {
	if off == 0 {
		return true
	}
	b := []byte{0}
	_, err := f.ReadAt(b, off-1)
	return err == nil && b[0] == '\n'
}

// ReadFrom is the complete lines from byteOffset to EOF, normalized. A trailing partial line (mid-append) is left for
// the next read: Cursor only moves past complete lines, so it always lands on a newline and can't split a multi-byte
// character.
//
// A gap past TailMaxBytes (a stale or caller-supplied `after`, or a huge burst) gives a bounded tail with Reset
// instead, so the read stays bounded and the caller rebuilds rather than streaming megabytes. removed: normalizeLines'.
func ReadFrom(file string, byteOffset int64, resetMaxItems int, removed ...string) Chunk {
	noUpdate := Chunk{Items: []model.TimelineItem{}, Cursor: byteOffset}
	st, err := os.Stat(file)
	if err != nil {
		return noUpdate
	}
	size := st.Size()
	if size <= byteOffset {
		return noUpdate
	}
	if size-byteOffset > TailMaxBytes {
		// tailUnsafe, not ReadTail: a failed tail read is no update, never an empty reset that would clear the
		// client's log and rewind the cursor.
		tail, err := tailUnsafe(file, resetMaxItems, removed)
		// No complete line in the window (a single unterminated line past the cap), or no progress (a truncate or
		// recreate race): the next read makes progress once a complete line lands.
		if err != nil || !tail.hadCompleteLine || tail.cursor <= byteOffset {
			return noUpdate
		}
		// A window of only skipped lines (system/meta/summary) moves the cursor without a reset, so the watcher
		// catches up instead of re-reading the same window every poll.
		return Chunk{Items: tail.items, Cursor: tail.cursor, Reset: len(tail.items) > 0}
	}
	f, err := os.Open(file)
	if err != nil {
		return noUpdate
	}
	defer f.Close()
	buf := make([]byte, size-byteOffset)
	read, err := readAt(f, buf, byteOffset)
	if err != nil || read == 0 {
		return noUpdate
	}
	// Only the bytes actually read (a truncate between the stat and the read gives a short read); the newline found in
	// byte space keeps the cursor byte-exact even mid multi-byte char.
	data := buf[:read]
	lastNl := bytes.LastIndexByte(data, '\n')
	if lastNl == -1 {
		return noUpdate
	}
	return Chunk{Items: normalizeLines(string(data[:lastNl+1]), removed...), Cursor: byteOffset + int64(lastNl) + 1}
}

type Tail struct {
	Items  []model.TimelineItem // never nil
	Cursor int64
	// true when older items were dropped (byte cap or maxItems)
	Truncated bool
}

// tailResult is a tail read. hadCompleteLine tells a window with at least one complete line (the cursor may move) from
// one holding a single unterminated line past the cap (no progress possible), whether or not those lines gave items.
type tailResult struct {
	items           []model.TimelineItem
	cursor          int64
	truncated       bool
	hadCompleteLine bool
}

// tailUnsafe is the tail read, failing on fs errors: ReadTail makes a failure an empty tail, ReadFrom no update.
func tailUnsafe(file string, maxItems int, removed []string) (tailResult, error) {
	f, err := os.Open(file)
	if err != nil {
		return tailResult{}, err
	}
	defer f.Close()
	// the open file's size, not the path's, so the size and the read see the same file; a truncate after this still
	// gives a short read, handled below, so the cursor never passes bytes read from the file
	st, err := f.Stat()
	if err != nil {
		return tailResult{}, err
	}
	size := st.Size()
	start := max(0, size-TailMaxBytes)
	if size == start {
		return tailResult{items: []model.TimelineItem{}, cursor: size}, nil
	}
	buf := make([]byte, size-start)
	read, err := readAt(f, buf, start)
	if err != nil {
		return tailResult{}, err
	}
	if read == 0 {
		// truncated below start since the stat: the cursor at the real EOF, so a later read isn't stuck past it
		st, err := f.Stat()
		if err != nil {
			return tailResult{}, err
		}
		return tailResult{items: []model.TimelineItem{}, cursor: st.Size()}, nil
	}
	// Newlines are found in byte space, so an incomplete multi-byte char at EOF can't skew the cursor; hadCompleteLine
	// looks at the whole window, so a completed line past the cap still moves the cursor.
	data := buf[:read]
	lastNl := bytes.LastIndexByte(data, '\n')
	hadCompleteLine := lastNl != -1
	cursor := start
	if hadCompleteLine {
		cursor = start + int64(lastNl) + 1
	}
	// begun mid-line: the leading partial line isn't parsed
	bodyStart := 0
	if !atLineStart(f, start) {
		if firstNl := bytes.IndexByte(data, '\n'); firstNl == -1 {
			bodyStart = read
		} else {
			bodyStart = firstNl + 1
		}
	}
	usable := ""
	if hadCompleteLine && bodyStart <= lastNl {
		usable = string(data[bodyStart : lastNl+1])
	}
	all := normalizeLines(usable, removed...)
	truncated := start > 0 || len(all) > maxItems
	if len(all) > maxItems {
		all = all[len(all)-maxItems:]
	}
	return tailResult{items: all, cursor: cursor, truncated: truncated, hadCompleteLine: hadCompleteLine}, nil
}

// FindLastItem is the newest item matching pred, scanning the file backwards from EOF (at most maxBytes, normally
// FindLastItemMaxBytes): for an item scrolled out of the tail window, e.g. the last real user request in a long
// tool-heavy session. Only lines that can hold a user turn are parsed. nil if none or unreadable.
func FindLastItem(file string, pred func(model.TimelineItem) bool, maxBytes int64) *model.TimelineItem {
	var hit *model.TimelineItem
	scanLinesBack(file, maxBytes, func(line string) bool {
		// a user line, or a message the user sent mid-turn (a queued_command attachment, whose raw line has no "user")
		if !strings.Contains(line, `"user"`) && !strings.Contains(line, `"queued_command"`) {
			return false
		}
		hit = LastMatch(NormalizeLine(line), pred)
		return hit != nil
	})
	return hit
}

// LastMatch is the last of items matching pred, nil for none.
func LastMatch(items []model.TimelineItem, pred func(model.TimelineItem) bool) *model.TimelineItem {
	for i := len(items) - 1; i >= 0; i-- {
		if pred(items[i]) {
			return &items[i]
		}
	}
	return nil
}

// lastModelMaxBytes is how far back LastReply looks for a reply.
const lastModelMaxBytes = 8 * 1024 * 1024

// LastReply is the model of the newest reply in a transcript (an assistant line's message.model, so a /model switch
// shows from its first reply on), not a subagent's (a sidechain) nor Claude Code's own (`<synthetic>`: an API error,
// say), and the Claude Code version that wrote it (the line's version: the one running, once it has replied). "" when
// none is within lastModelMaxBytes of the end (a fresh session) or the file can't be read.
func LastReply(file string) (modelID, version string) {
	scanLinesBack(file, lastModelMaxBytes, func(line string) bool {
		if !strings.Contains(line, `"assistant"`) {
			return false
		}
		var l struct {
			Type        string `json:"type"`
			IsSidechain bool   `json:"isSidechain"`
			Version     string `json:"version"`
			Message     struct {
				Model string `json:"model"`
			} `json:"message"`
		}
		if json.Unmarshal([]byte(line), &l) != nil || l.Type != "assistant" || l.IsSidechain || l.Message.Model == "" || l.Message.Model == "<synthetic>" {
			return false
		}
		modelID, version = l.Message.Model, l.Version
		return true
	})
	return modelID, version
}

// scanLinesBack calls hit on the file's lines, newest first, reading backwards from EOF in 1 MiB chunks (at most
// maxBytes), until hit returns true. Stops quietly on a read error.
func scanLinesBack(file string, maxBytes int64, hit func(line string) bool) {
	const chunk = 1024 * 1024
	f, err := os.Open(file)
	if err != nil {
		return
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil {
		return
	}
	pos := st.Size()
	floor := max(0, pos-maxBytes)
	whole := atLineStart(f, floor) // the line at the floor is complete
	var carry []byte               // the partial first line of the chunk after this one
	for pos > floor {
		start := max(floor, pos-chunk)
		buf := make([]byte, pos-start)
		read, err := readAt(f, buf, start)
		if err != nil {
			return
		}
		data := append(buf[:read], carry...)
		// below the floor/start the first line may be partial: kept for the next chunk
		firstNl := -1
		if start > 0 {
			firstNl = bytes.IndexByte(data, '\n')
		}
		body := ""
		switch {
		case start == floor && whole:
			body = string(data)
			carry = nil
		case firstNl == -1:
			carry = data
		default:
			body = string(data[firstNl+1:])
			carry = data[:firstNl]
		}
		lines := strings.Split(body, "\n")
		for i := len(lines) - 1; i >= 0; i-- {
			if hit(lines[i]) {
				return
			}
		}
		pos = start
	}
}

// ReadTail is the initial load: the last maxItems items of the complete lines in the file's last TailMaxBytes, with
// the cursor at the end of the last complete line. Truncated says older items exist above. An empty tail if the file
// can't be read. removed: normalizeLines'.
func ReadTail(file string, maxItems int, removed ...string) Tail {
	t, err := tailUnsafe(file, maxItems, removed)
	if err != nil {
		return Tail{Items: []model.TimelineItem{}}
	}
	return Tail{Items: t.items, Cursor: t.cursor, Truncated: t.truncated}
}
