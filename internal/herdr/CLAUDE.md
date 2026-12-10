# internal/herdr

herdr's socket API, over model alone: `client.go`, one request per connection (`Call`; `ErrNoAnswer` once it went out
and herdr closed without an answer) and the `Client`, a persistent event subscription that keeps a State current, with
reconnect, on one actor goroutine (`Wait`: a request with no deadline, for herdr's waits); the git context it lacks
comes from its caller's `Enrich` and `Resolve` (internal/gitx, given by internal/app's `withWorktrees`, serve.go).
`pane.go`: a pane's `pane.get` and its live screen's read (`GetPane`, `ScreenRead`, `AppScroll`).

- The routing-table test (`client_test.go`'s `TestSubscribedEventsAreRouted`) asserts every subscribed lifecycle event
  is either rebuild-triggering or applied: keep it in sync with `buildSubscriptions`.
- The client replays `testdata/scenarios` (`testdata/README.md`), on a FakeClock kept at the real time's pace
  (`runScenario`), which a scenario may jump over a long wait (`Client.Jump`: ack-timeout's 10 s).
- herdr's API schema (`herdr api schema --json`, protocol 22 = herdr 0.9.5) is saved in
  `testdata/herdr-schema/`; `internal/herdr/schema_test.go` checks every method,
  parameter, decoded field and event field the bridge uses against it (`internal/app/herdr_schema_test.go` the
  types that package decodes itself). A new herdr field or event the bridge reads goes into one of them too.


## Verified herdr socket API behavior (hard-won; don't rediscover)

Verified live against herdr 0.7.3 / protocol 16:

- **One connection = one request.** The server closes the socket after each
  response. Only `events.subscribe` keeps a connection open.
- **Event names arrive in mixed forms**: lifecycle events in underscore form
  (`pane_created`, `workspace_focused`), typed subscription events in dot form
  (`pane.agent_status_changed`). Normalize before dispatch.
- `pane.agent_status_changed` subscriptions are **per pane_id** — the pane set
  changing requires a snapshot re-fetch and a fresh subscribe connection.
- `session.snapshot` result is nested under `result.snapshot`.
- **`pane.send_input` wraps text in bracketed paste** when the app enables it,
  and apps discard control sequences inside a paste. Raw bytes (e.g. SGR mouse
  wheel) must go through `pane.send_text`. A composed message submits reliably as
  a single `send_input` carrying both `text` and `keys:["enter"]` (verified live
  against Claude Code: single-line, multi-line, and large pastes all submit) — the
  enter is a real keypress, not swallowed by the paste.
- **Clearing a Claude Code composer before sending (so a yoicks message can't
  merge with a draft the user typed straight into the pane, which yoicks can't
  read).** Send raw `Ctrl+U` (0x15) via `pane.send_text`: it kills to the start of
  the current line, so a multi-line draft needs it repeated — the bridge sends
  ~30, which walks up any realistic draft and is a no-op once empty (verified
  live). It's the safe choice: `Ctrl+C` *would* clear the whole composer in one
  keystroke but a second press exits Claude Code and it interrupts a running
  agent; `Esc` does not clear at all. Known edge: `Ctrl+U` leaves the after-cursor
  tail if the cursor sits mid-line in a multi-line draft (unusual — a just-typed
  draft has the cursor at the end).
- **Selecting a numbered menu option (e.g. AskUserQuestion) is one atomic
  keystroke: the option's digit sent as a raw byte via `pane.send_text`.** Pressing
  the digit selects AND submits the option — no Enter, no cursor movement (verified
  live: sending `"3"` to an AskUserQuestion answered "cherry" outright). It MUST go
  as a raw keystroke: a digit in `send_input` `text` is bracketed-paste-wrapped and
  ignored by the menu, and a digit in `send_input` `keys` is dropped (herdr's `keys`
  are named keys only). Because the digit is atomic, the bridge's answer path sends
  just the digit — no follow-up read/Enter/arrow that could land on a later prompt,
  and the `❯` position is irrelevant (selection is by number). The startup trust
  prompt is a different widget (Enter/Esc only, no digits). On herdr 0.9.5 it *does*
  surface as a `blocked` pane (seen live: a claude started in an untrusted dir reports
  `agent_status: blocked`), so a new agent's first task is withheld until it's answered.
- **Starting agents changed in herdr 0.8** (verified live on 0.9.5 / protocol 22).
  `agent.start` no longer creates a pane or takes `argv`/`cwd`/`workspace_id`: it is
  `{ name, kind, pane_id, args? }` and launches into an existing **idle shell pane**, so
  open one first (`tab.create` → `root_pane`, `pane.split` → `pane`, or
  `worktree.create`'s `root_pane`). A just-opened pane answers `agent_pane_busy`
  until its shell is up — retry briefly (herdr's CLI does too). `name` must match
  `^[a-z][a-z0-9_-]{0,31}$` (also for `agent.rename`). `agent.send` is gone; use
  `agent.prompt { target, text }`, which answers `agent_not_ready` until `agent.get`
  shows `interactive_ready: true`.
- **herdr's waits** (0.9.5): `agent.prompt { target, text, wait: { until } }` is
  **edge** — it answers (`agent_prompted`) once the turn the prompt started ends in an `until`
  status, or `agent_prompt_stalled` when no working/blocked came within 5 s (submitted, never
  taken up: below). `agent.wait { target, until }` is **level** (`agent_info` at once when the status already
  matches, exactly: `done` doesn't match `until: [idle]`). Neither has a deadline of its own, so
  they go on a no-deadline connection (`herdr.Client.Wait`), and `until` always lists both idle
  and done. `interactive_ready` is often null on a running agent: a prompt is tried, and only an
  `agent_not_ready` answer is waited out. An agent already at a dialog (a permission, the folder-trust
  question of a new dir) refuses a prompt with `agent_blocked` before any input is sent (herdr 0.9.5's
  `agent prompt --help`, met in the pilot): the headless orchestrator's tools then say "task not sent"
  and wake it once the agent is idle, as for `agent_not_ready` at startup.
- **`interactive_ready` can come before Claude Code takes a submit** (herdr 0.9.5 source + its
  server log: two workers started at once). herdr calls a launched agent ready 3 s
  after `agent.start` once its screen looks idle; `agent.prompt` (bracketed-paste text, then Enter
  300 ms on) then landed 6–11 s before Claude Code's SessionStart: the text stayed in its input
  box, the Enter was dropped, and herdr answered `agent_prompt_stalled`. Only that stall tells,
  so "delivered" waits it out (`deliveryWindow`, 7 s; worker's `deliverTask`: `wait.timeout_ms` 8 s, over
  the 5 s gate, so `timeout` means working) and a stall gets Enter again (`worker.TakeUp`:
  `agent.send_keys ["enter"]`, only at idle/done, never at a dialog; given up, Ctrl+U clears the
  box). `agent_not_running` only comes after the submission: the agent ended on it (`/exit`, a
  crash, its pane closed): delivered, nothing to follow (`worker.ErrEnded`; past the window, a wake-up).
  Each start's and delivery's MCP call is kept past the 60 s with progress, as approve's is.
- **Only an ANSI read tells Claude Code's greyed prompt suggestion from typed text** (0.9.5, Claude Code 2.1.322):
  its input line, right under the box's `─` rule, reads `❯`, an NBSP, then `ESC[0m ESC[2m<suggestion>ESC[0m`
  (typed text plain, an empty box's cursor `ESC[7m ESC[0m`); a past message's `❯` has a grey background and a blank
  line over it. ANSI lines end in `\r\n`, a stripped ANSI read isn't the text read byte for byte (padding, line
  counts), and `detection` is text only whatever the `format`.
- herdr emits focus events ~10/s during desktop activity. Never let them
  trigger WS pushes; apply them to the model silently.
- **`done` vs `idle` is the server's per-pane `seen` flag, and only focus sets it**
  (checked in herdr 0.9.5 source): `pane.focus` / `agent.focus` / tab or workspace
  switches mark the active tab seen; reads don't; no API sets `seen` alone. Focus
  would switch the PC's screen, so the PWA keeps its own "seen done" record
  (`markSeen`/`shownStatus` in `web/src/shared/dashboard-group.ts`, localStorage) and leaves
  herdr's state alone. herdr's TUI clients likewise track viewed completions per client.
  The record is keyed on herdr's `completion_seq` (which completion it is), which is
  **only in `agent.list`/`agent.get`** — not in snapshots or `pane.agent_status_changed` —
  so the bridge fetches `agent.list` after each snapshot (a connect's or a rebuild's: after
  the reconcile snapshot its subscription's ack brings, so once) and each status change
  (`model.ApplyCompletionSeqs` → `completionSeq`, plus `state_change_seq` → `stateChangeSeq`, a
  server-wide counter that orders status changes; verified live on 0.9.5). Not `sinceUnixMs`:
  that resets on a bridge restart.
  Don't fake it with `pane.report_agent`: that hijacks the agent's hook lifecycle authority.
- Invalid enum values in request params make herdr **drop the connection
  without a response** (surfaces as opaque "connection closed"). The bridge
  validates enums in REST routes and returns a clear 400 instead.
- `recent` reads cap at 1000 lines regardless of the requested count.
- **`visible` is the desktop's viewport, not the live screen** (herdr 0.9.5 source + live): scrolled
  up in herdr (`pane.get` `scroll.offset_from_bottom > 0`), it keeps returning that old text while a
  prompt waits at the bottom — the phone then found no menu at all. `recent` (and `detection`,
  text only) stay at the bottom, so every screen read (internal/herdr's `ScreenRead`) is `detection`
  for text and `recent` with `lines = viewport_rows` for ANSI, scrolled or not: a branch on the
  scroll state would race a scroll between `pane.get` and the read. Never a `recent` *text* read
  of the screen: asking more rows than an idle alt-screen agent's screen has (it can shrink after
  `pane.get`) makes herdr scroll the app to capture history; ANSI reads never do.

## Open follow-ups

- **herdr-client edge cases**:
  1. Overlapping snapshots are applied in arrival order, so an older one answering last can
     overwrite a newer state (a rename, say). Fix: number the requests; for an older answer,
     only drain the event buffer.
  2. A worktree filled in from the cwd (herdr sent none) is treated as herdr's on the next fill:
     if that dir stops being a git checkout, the old worktree and branch show until the next
     snapshot. Fix: remember which worktrees were filled in and let git's answer replace them.
- **`custom_status` and `agent_message` aren't read**: herdr 0.9.5's schema has neither (protocol 22 has
  `state_labels`). If herdr starts filling them (or `state_labels` turns out to carry such a line), an agent's card could
  show it as a dim line: the fields on `RawPane`/`AgentInfo` and `model.ApplyEvent`, `schema_test.go`'s field lists, the
  contract, the card.
