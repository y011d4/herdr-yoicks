# internal/transcript

Claude Code's JSONL session transcripts, for the chat, over model alone: `normalize.go`, pure, a line → TimelineItems
(`NormalizeLine`), and `transcript.go`, a session's file found (`Resolve`) and read (`ReadTail`, `ReadFrom`,
`FindLastItem`, `LastReply`). Their comments have the rules; the route is `reference/api.md`'s
`GET /api/panes/:paneId/transcript`, its WS watch internal/app's `ws.go`.

- **A pane's transcript is exact, never the newest by mtime**: herdr's `agent_session.value` (source `herdr:claude`) is
  the file's stem, `<root>/<slug>/<value>.jsonl` (`Slug`), looked for under the pane's cwd's slug first (its
  `foreground_cwd`, else `cwd`), then in every project dir (the cwd it was launched in can differ). Not there (a remote
  or containerized claude, another `CLAUDE_CONFIG_DIR`): `available: false`, and the web keeps the terminal. The chat
  is an additive, feature-detected layer; the terminal stays every agent's view.
- **Confined**: reads only under the roots the caller passes (an account's own, `CLAUDE_CONFIG_DIR/projects`, for a
  caller confined to one: `Overview`, a Desk's transcript; `DefaultRoots` for the web UI, no account's, then the pane's
  claude's own root read via /proc: internal/app's `resolvePaneTranscript`), the session id
  a bare stem (`IsSessionID`), the file a regular one still under its root with symlinks resolved (`safeRealFile`). The
  session id and cwd come from herdr, never the client, which sends a pane id: the route's `session` query param is an
  equality gate (internal/app's `panes.go`), never part of a path.
- **The cursor** always sits on a newline (a trailing partial line waits for the next read; multi-byte safe); a gap past
  `TailMaxBytes` gives a bounded tail with `Reset`. The WS watch re-resolves the session id every 5 s, so `/clear`'s new
  file is a `reset`.
- Traps `NormalizeLine` handles (verified live; its comments have the detail):
  - a message sent while the agent works is queued (`queue-operation` `enqueue`). Taken in mid-turn at a tool boundary
    (`remove`, `reason: "absorbed_mid_turn"`), it never becomes a `user` line: only an `attachment` `queued_command`
    with a human origin, or none under `claude -p`, records it (`prompt`: a string or content blocks); waiting for the
    turn's end (`dequeue`), it becomes a normal `user` line. Task notifications' and peers' queued commands stay
    hidden. Until it is taken in, the transcript has only its `enqueue` line (no content for one with images), so a
    Desk's chat draws the bridge's outbox (internal/app's `headless_outbox.go`, `command_lifecycle`, 2.1.332). A line's
    uuid (a queued command's `attachment.source_uuid`) becomes the user item's `id`, which the outbox entry matches;
  - what the model says between tool calls can be a `thinking` block whose signature says `narration` (`Narration`,
    2.1.322): made an assistant item, shown;
  - a reply the model's safeguards stopped is an API error's synthetic line with the `stop_reason` `refusal` (2.1.349 on):
    the item's `Refused`. Its words change with the refusal's category, so they are never read. The live test's `refused` item.
