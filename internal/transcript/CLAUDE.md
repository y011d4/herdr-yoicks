# internal/transcript

Claude Code's JSONL session transcripts for the chat, over model alone: `normalize.go`, pure JSONL line →
TimelineItem[] (`NormalizeLine`), and `transcript.go`, a session's file resolved (`Resolve`, confined to the projects
roots) and tailed (`ReadTail`, `ReadFrom`).

## The chat view (Claude Code transcript rendering)

A claude pane can be shown as a structured chat timeline instead of the raw
terminal. It does NOT scrape the terminal — it tails Claude Code's own JSONL
session transcript on disk. Terminal view stays the universal fallback for every
agent; chat is an additive, feature-detected layer (`available`), so
vendor-neutrality is preserved.

- **Exact pane→transcript mapping (don't use newest-mtime).** herdr's raw pane
  carries `agent_session = { source:"herdr:claude", value:"<uuid>" }` (seen via
  `session.snapshot` / `pane.get`). That `value` IS the transcript filename:
  `~/.claude/projects/<slug>/<value>.jsonl`, slug = `cwd.replace(/[/._]/g,'-')`.
  A pane's launch cwd can differ from its current `foreground_cwd`, so resolve by
  the slug first, then fall back to globbing `~/.claude/projects/*/<value>.jsonl`.
- **Graceful degradation is expected.** Some claude sessions' transcripts aren't
  on this host (remote/containerized, alternate `CLAUDE_CONFIG_DIR`) → the endpoint
  returns `available:false` and the client keeps the terminal. Never guess a
  wrong session by mtime.
- Reads are confined to the projects roots the caller passes `Resolve` (sessionId regex + path containment), never
  others: an account's own (`CLAUDE_CONFIG_DIR/projects`) for a caller confined to one (`Overview`, a Desk's
  transcript), `DefaultRoots` (`~/.claude/projects` and each `~/.config/claude/<name>/projects`) for the web UI's,
  which is no account's (then the pane's claude's own root, read via /proc).
  The client only sends a paneId — sessionId/cwd come from herdr. The `session`
  query param is an equality gate only, never used to build a path.
- **A message sent while the agent is working may never become a `user` line.**
  Claude Code queues it (`queue-operation` enqueue). If it is taken in mid-turn at a
  tool boundary (`remove`, `reason: "absorbed_mid_turn"`), the only record is
  `{type:"attachment", attachment:{type:"queued_command", origin:{kind:"human"}, prompt}}`
  (`prompt`: string or content blocks); if it waits for the turn to end (`dequeue`) it
  becomes a normal `user` line. `transcript.NormalizeLine` maps the human `queued_command` to a
  user item; `task-notification` / `peer` queued commands stay hidden (verified live).
  Until then the transcript has only its `enqueue` line (no content for one with images), so a Desk's chat draws the
  bridge's **outbox** instead (below). Verified on 2.1.332 (`claude -p`, stream-json): a message written with a `uuid`
  gets `command_lifecycle` events (`queued` as read, `started` as taken in, at its turn or a tool boundary, then
  `completed`; `cancelled` after `started` where an interrupt overtook it before its turn began, with no line: the
  interrupt gives it back), and its line keeps that uuid (a turn's `user` line as `uuid`, a `queued_command` as
  `attachment.source_uuid`; `NormalizeLine` puts it in the user item's `id`). Without a uuid, none.
- **What the model says between tool calls can be a `thinking` block** (narration: the
  explanation before a question, say). Only its `signature` tells it from thinking: base64
  protobuf whose string at field 2 → 1 → 8 is `"narration"` (`"thinking"` otherwise; Claude Code
  2.1.322's classifier, seen in a real session). `NormalizeLine` makes it an assistant
  item (`narration`), so the Desk shows it; as thinking it was hidden.
- The tailer reads new bytes from a byte cursor that always sits on a newline
  boundary (safe for multi-byte UTF-8); a trailing partial line is left for the
  next read. WS `watch_transcript` re-resolves the session id each tick so a
  mid-session reset (`/clear` → new session file) triggers a `reset` rebuild.

