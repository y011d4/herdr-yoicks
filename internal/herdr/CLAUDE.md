# internal/herdr

herdr's socket API, over model alone. `client.go`: `Call`, one request per connection (`ErrNoAnswer` once it went out
and herdr closed without an answer), and the `Client`, a persistent event subscription that keeps a State current, with
reconnect, on one actor goroutine (`Wait`: a request with no deadline, for herdr's waits). The git context herdr omits
comes from the `Enrich` and `Resolve` callbacks its caller gives it (internal/app's `withWorktrees`, serve.go:
`gitx.Enrich`, `gitx.Refresh`).
`pane.go`: a pane's `pane.get` and its live screen's read (`GetPane`, `ScreenRead`, `AppScroll`).

- `client_test.go`'s `TestSubscribedEventsAreRouted` asserts every subscribed lifecycle event is either
  rebuild-triggering or applied: keep it in sync with `buildSubscriptions`.
- The client replays `testdata/scenarios` (`testdata/README.md`), on a FakeClock kept at the real time's pace
  (`runScenario`), which a scenario may jump over a long wait (`Client.Jump`: ack-timeout's 10 s).
- herdr's API schema (`herdr api schema --json`, protocol 22 = herdr 0.9.5) is saved in `testdata/herdr-schema/`;
  `schema_test.go` checks every method, parameter, decoded field and event field the bridge uses against it, and its
  header says how to check another herdr (`internal/app/herdr_schema_test.go`: internal/worker's types and the
  statuses the wake-ups name). A new herdr field or event the bridge reads goes into one of them too.

## Verified herdr socket API behavior (hard-won; don't rediscover)

Verified live against herdr 0.7.3 / protocol 16 unless a version is named. Where the bridge relies on one, the code's
comment there has the detail.

- **One connection = one request**: the server closes the socket after each response; only `events.subscribe` keeps
  one open.
- **Event names arrive in mixed forms**: lifecycle events underscored (`pane_created`, `workspace_focused`), typed
  subscription events dotted (`pane.agent_status_changed`); normalized before dispatch. `pane.agent_status_changed` is
  subscribed **per pane_id**, so a change in the pane set needs a snapshot re-fetch and a fresh subscribe connection.
  `session.snapshot`'s result is nested under `result.snapshot`.
- herdr emits focus events ~10/s during desktop activity: never let them trigger WS pushes; apply them silently.
- An invalid enum value in a request's params makes herdr **drop the connection without a response** (an opaque
  "connection closed"): the REST routes validate enums and answer a clear 400 instead (internal/app's `panes.go`).
- `recent` reads cap at 1000 lines regardless of the requested count.
- **`pane.send_input` wraps text in bracketed paste** when the app enables it, and apps discard control sequences inside
  a paste: raw bytes (an SGR mouse wheel, Ctrl+U, a menu's digit) go through `pane.send_text`. A composed message
  submits reliably as one `send_input` carrying both `text` and `keys:["enter"]` (single-line, multi-line and large
  pastes: the Enter is a real keypress, not swallowed by the paste).
- **Clearing a Claude Code composer** (so a yoicks message can't merge with a draft typed straight into the pane, which
  yoicks can't read): ~30 raw Ctrl+U (each kills to the line's start, walking up a multi-line draft; a no-op once
  empty: internal/worker's `ComposerClear`). Never Ctrl+C (a second press exits Claude Code, and it interrupts a
  running agent); Esc clears nothing. Known edge: Ctrl+U leaves the tail after a cursor sitting mid-line in a
  multi-line draft.
- **A numbered menu's option (AskUserQuestion's) is one atomic keystroke: its digit, raw, by `pane.send_text`**. It
  selects AND submits: no Enter, no cursor movement, the `❯` position irrelevant (verified: `"3"` answered "cherry"
  outright), so the answer path sends just the digit, nothing that could land on a later prompt. A digit in
  `send_input`'s `text` is bracketed-pasted and ignored by the menu, in its `keys` dropped (named keys only). The
  startup trust prompt is another widget (Enter/Esc only, no digits); on herdr 0.9.5 it surfaces as a `blocked` pane
  (a claude started in an untrusted dir), so a new agent's first task is withheld until it's answered.
- **Starting agents changed in herdr 0.8** (verified on 0.9.5 / protocol 22): `agent.start` creates no pane and takes no
  `argv`/`cwd`/`workspace_id`; it launches into an existing **idle shell pane**, opened first. `agent.send` is gone for
  `agent.prompt`. The calls, `agent_pane_busy`, `agent_not_ready` and the name's pattern: internal/worker's
  `lifecycle.go` header.
- **herdr's waits** (0.9.5): `agent.prompt { target, text, wait: { until } }` is **edge** (`agent_prompted` once the
  turn the prompt started ends in an `until` status; `agent_prompt_stalled` when no working/blocked came within 5 s:
  submitted, never taken up). `agent.wait { target, until }` is **level** (`agent_info` at once when the status
  already matches, exactly: `done` doesn't match `until: [idle]`). Neither has a deadline of its own, so they go on a
  no-deadline connection (`Client.Wait`), and `until` always lists both idle and done. `interactive_ready` is often
  null on a running agent: a prompt is tried, and only an `agent_not_ready` answer is waited out. An agent already at
  a dialog (a permission, a new dir's folder-trust question) refuses a prompt with `agent_blocked` before any input is
  sent (`agent prompt --help`): the Desk's tools then say "task not sent" and wake it once the agent is idle
  (internal/app's `headless_wakeups.go`).
- **`interactive_ready` can come before Claude Code takes a submit** (0.9.5's source and server log: two workers
  started at once): herdr calls a launched agent ready 3 s after `agent.start` once its screen looks idle; the prompt's
  text then stayed in the input box, its Enter dropped, 6–11 s before Claude Code's SessionStart, and herdr answered
  `agent_prompt_stalled`: only that stall tells. `agent_not_running` comes only after the submission (the agent ended on
  it: `/exit`, a crash, its pane closed). The bridge's waits and its Enter again: internal/worker's `deliver.go`
  (`deliverTask`, `PromptTaken`, `TakeUp`, `ErrEnded`) and internal/app's `headless_wakeups.go` (`deliveryWindow`).
- **Only an ANSI read tells Claude Code's greyed prompt suggestion from typed text** (0.9.5, Claude Code 2.1.322):
  its input line, right under the box's `─` rule, reads `❯`, an NBSP, then `ESC[0m ESC[2m<suggestion>ESC[0m`
  (typed text plain, an empty box's cursor `ESC[7m ESC[0m`); a past message's `❯` has a grey background and a blank
  line over it. ANSI lines end in `\r\n`, a stripped ANSI read isn't the text read byte for byte (padding, line
  counts), and `detection` is text only whatever the `format`.
- **`done` vs `idle` is the server's per-pane `seen` flag, and only focus sets it** (0.9.5 source): `pane.focus`,
  `agent.focus` and tab or workspace switches mark the active tab seen; reads don't; no API sets `seen` alone. Focus
  would switch the PC's screen, so the PWA keeps its own record, as herdr's TUI clients each do
  (`web/src/shared/dashboard-group.ts`), keyed on herdr's `completion_seq`, which is **only in
  `agent.list`/`agent.get`**, not in snapshots or `pane.agent_status_changed`: the client fetches `agent.list` after
  each snapshot and each status change (`refreshCompletionSeqsSoon`, which brings `state_change_seq`, a server-wide
  counter that orders status changes, too). Not `sinceUnixMs`: that resets on a bridge restart. Don't fake it with
  `pane.report_agent`: that hijacks the agent's hook lifecycle authority.
- **`visible` is the desktop's viewport, not the live screen** (0.9.5 source and live): scrolled up in herdr, it keeps
  returning that old text while a prompt waits at the bottom. Every screen read goes through `ScreenRead` (its comment:
  `detection` for text, `recent` for ANSI, scrolled or not). Never a `recent` *text* read of the screen: asking more
  rows than an idle alt-screen agent's screen has makes herdr scroll the app to capture history.

## Open follow-ups

- **herdr-client edge cases**:
  1. Overlapping snapshots are applied in arrival order, so an older one answering last can overwrite a newer state (a
     rename, say). Fix: number the requests; for an older answer, only drain the event buffer.
  2. A worktree filled in from the cwd (herdr sent none) is treated as herdr's on the next fill: if that dir stops being
     a git checkout, the old worktree and branch show until the next snapshot. Fix: remember which worktrees were
     filled in and let git's answer replace them.
- **`custom_status` and `agent_message` aren't read**: herdr 0.9.5's schema has neither (protocol 22 has
  `state_labels`). If herdr starts filling them (or `state_labels` turns out to carry such a line), an agent's card
  could show it as a dim line: the fields on `RawPane`/`AgentInfo` and `model.ApplyEvent`, `schema_test.go`'s field
  lists, the contract, the card.
