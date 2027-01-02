# internal/app

The server and the Desks' headless orchestrators: one package, as they share the server's state, split into files by
domain. The routes and State are the docs' contract (`site/docs/en/reference/api.md`), what a Desk does for the user
`guide/desk.md`, the Claude Code checks (live test, canary, matrix, supported list) `development.md`. A domain's routes
are in its package's note: questions (`question*.go`) internal/question, crit (`crit.go`) internal/review, schedules
(`scheduler.go`) internal/schedule, config and Desks (`desks.go`) internal/desk, to-dos (`todos.go`) internal/todo,
activity (`activity.go`) internal/activity.

## Files

- `routes.go` — the API as a table (`routes`: method, path or pattern, handler; the first match serves, none is a 404;
  the token checked before any `/api` one). `httpapi.Secure` first sets every answer's headers (`httpapi.Security`:
  `AppPolicy`, the app's CSP, `script-src 'self'`, no object, base or frame ancestor; `nosniff`; `Referrer-Policy:
  no-referrer`); a review's and a page's put their own CSP over it. The tests' `headerCheck` wraps
  `startBridge`'s handler and fails any answer without them, or with two values.
- The handlers, by domain: `panes.go`, `agents.go`, `orchestrators.go`, `todos.go`, `activity.go`, `desks.go`,
  `scheduler.go`, `crit.go`, `question*.go`, `topics.go` (a Desk's topics from its whole transcript, as the web's chat
  has a tail only, and the topic of each activity event about a worker: `topicIndex`, read on by byte offset as the file
  grows, afresh for another file or a shorter one).
- `server.go` — the wiring and the minute's tick; `alerts.go` — a Desk's alerts, the claude check, a failed deploy;
  `ws.go` — WS (state pushes, per-client pane + transcript watch); `serve.go` — the bridge process (`Version`, set by
  `scripts/release.sh`; `ConnectHint`, the CLI's too). A pane's `pane.get` and screen read: internal/herdr's `pane.go`.
- `headless.go` — a Desk's runner; its parts beside it, each part's rules pure in its file: `headless_child.go` (the
  process), `headless_outbox.go` (the user's messages), `headless_questions.go`, `headless_wakeups.go` (its workers'
  wake-ups, `deskText`), `headless_handover.go` (what a Clear hands over), `headless_stream.go` (pure: a stdout line →
  status, completionSeq, usage, warnings), `headless_tools.go` (its MCP server), `pages.go` (its `page` tool's HTML
  pages, their route, a Desk's list for the app),
  `search.go` (its `search` tool), `claude_versions.go` (the supported list).
- `tools/fakeclaude` (built as `claude`; `YOICKS_CLAUDE_BIN` points the bridge at it) stands in for Claude Code in tests
  and checks, MCP calls included.

## Headless orchestrators

Each Desk is the bridge's own child, `claude -p` over stream-json, one `headlessRunner` each, started only by its Start
or by a bridge restart while it ran (its saved `wanted`). The code's comments carry the timings and the why; what
follows is what crosses files, or bites.

- **Not a pane.** Its State `paneId` is `hl:<name>`; the pane/agent routes and `watch_pane` refuse `hl:` (404 / nothing
  read), only the transcript route serves it (`resolvePaneTranscript`'s head). Its changes to done or blocked go out as
  an agent's do (`StatusChange{PaneID: "hl:<name>"}`), the blocked by `notification.show` too (never for `wc-` names);
  its warnings once per session and kind (WS `orchestrator_alert`, ntfy, `notification.show`). Trap: herdr plays a
  `notification.show`'s sound with its pop-ups off too, but shows none within 1 s of the one before (`rate_limited`), nor
  with no client attached.
- **A failed turn** (`failure`: a result's `is_error`, whatever its subtype) is told by a `turn_failed` warning, never as
  a done. Trap: the runner's own status for it is `failed`, which only `view` makes the State's `error`; the runner's
  `error` is a Desk that doesn't run, which every wake-up and schedule is refused on.
- **Saved** in its Desk's `state/session.json` (session, `wanted`, watches, `completionSeq`, which a phone's seen-done
  is keyed on, model, usage, undelivered messages, deferred questions, compactions, its last Clear with no handover).
  `state/mcp.json` (only the bridge writes it, `--mcp-config` in the argv) is the marker that tells its own orphan from
  a user's `claude --resume`.
- **Restarts** (`headless_child.go`): a crash resumes (`--resume`), more than 3 in 10 min is `error`; the bridge's
  shutdown stops them in parallel within `yoicks stop`'s 5 s, Pdeathsig the backstop. Trap: a session with no
  transcript yet can't be resumed, so it begins again under its id; one in another project dir of its account counts.
  Reload (`Reload`) keeps the watches and the workers' generation, as a crash's restart does (Stop and Start don't); it
  relies on Claude Code reading CLAUDE.md and its imports at each start, a resumed session's too, and loading no `@`
  import from outside the directory in `-p` (checked live on 2.1.322).
- **Interrupt** is a `control_request`, no answer in 2 s → kill + `--resume`. It gives back the user's last message
  (`restore`) only while its turn hasn't ended (`lastSent`); one that waits is first cancelled out of Claude
  Code's queue (`cancel`). Nothing is ever taken out of the session: no request that rewinds it (2.1.348 cut answered turns).
- **The outbox** (`headless_outbox.go`): a message is written with a uuid and followed by Claude Code's
  `command_lifecycle` (from `lifecycleSince`, decided at the child's start from `--version`); one never taken in is
  `undelivered` (`outboxEnd`), saved until `POST …/undelivered`. The chat draws them (`ChatLog.tsx`'s `Outgoing`). A
  message of wake-ups has a uuid too, to tell which turn took it in (`hlGiven`).
- **Model and limits.** Trap: `--resume` keeps the model the session last ran on, not the settings' default, so the
  model in effect is read back from Claude Code (`get_settings` at a start, `set_model`'s answer, each turn's init);
  the choice is passed as `--model` at each start. A `get_usage` answer without `model_scoped` (from its cache) changes
  nothing; the usage is saved because `rate_limit_event` comes only once a figure changes.
- **Compaction.** The context left comes from `get_context_usage` (`post_tokens` lacks the system prompt); a
  compaction's record is keyed by the boundary line's uuid, which the stream's `compact_boundary` carries too (2.1.332).
  The early one (`autoCompact`; its rule `autoCompactDue`, for the user guide/desk.md#auto-compact) is looked at from
  `broadcastState`, so it runs on its own goroutine (`compact` → `writeGated` takes `broadcastState`'s lock) and looks
  again with the write gate held. desk.json's `auto_compact` and `color` are taken up by `applyDesks`.

### Its questions

`approve` is the child's `--permission-prompt-tool`: AskUserQuestion becomes state `headless.pending`, and so does a use of
one of the Desk's own tools (desk.json's `tools`: `permissionQuestion`, `permission` true); anything else is denied
unasked (`headless_questions.go`; the answers' contract: api.md; the panel: `PromptPanel.tsx`).

- The State with it goes out before its `agent_status` (api.md): the web's OS notification takes the question's words from
  there. Neither ntfy nor the PC's notification ever has them (`TestHeadlessQuestionTold`).
- Trap: its tool_result in the stream while it is still pending means Claude Code gave the call up on its own (its MCP
  idle limit, as a machine wakes from a long sleep), never telling the bridge: `onLine` ends the question and the call,
  so a late answer is a 409.
- `/send` while a question is open or on its way is a 409 `question_pending`, unwritten, unless it names the question
  (Chat about this). A deferred question's answer is the user's message (`deferredAnswer`), so Send's refusals apply.
- The wake-ups wait in the bridge behind an open question (written, Claude Code would hold them unseen); past
  `deferAfter` the bridge puts the question off itself (`scheduleWakes`). A message of the user's never does: the
  composer stays locked while one is open.
- A permission is never put off, by the user or the bridge (its turn would go on without the use), so news waits behind
  it. Tools run side by side, so in a Desk with its own they ask one at a time (`turn`); one whose call ended while it
  waited its turn (`inTurn`: ■, its tool_result) asks nothing.

### Its tools and workers

- `headless_tools.go`: the MCP server (go-sdk, streamable HTTP on its own `127.0.0.1:0` listener). A bearer per child in
  its mcp.json, new at each start, revoked by Stop and Clear, so a call from an old child reaches nothing; an admitted
  call binds to its child's epoch (new at each start, Stop and Clear), and a watch or question it registers once that
  child is replaced is refused. The workers' generation, which a restart keeps, is separate.
- The tools are the CLI's orchestrator commands as functions (`overview`, `agent_get`, `agent_read`, `agent_prompt`,
  `agent_start`, `worktree_remove`), confined to its child's account; `agent_start` and a re-tasking `agent_prompt` take
  a `purpose` (internal/worker's `purpose.go`; the CLI has none, as it can't reach the bridge). `todo`: internal/todo.
  `schedule`: internal/schedule (saved by `saveConfig`, a command it sets waiting for the user's approval).
  `page`: `pages.go`, a worker's HTML file copied into the Desk's `pages/`, `<id>.html` its latest version, `<id>.<n>.html`
  the ones before (`pagesIn`, the one reader of the dir), `<id>.by` who made the latest: `ownPages` tells the Desk alone,
  with the file's place, for a page the user asks about (rules.md). What it is refused for, and where its script runs: its
  comments (`letScript`; `/page/open`, the way out for its links then). A new Chrome that stops holding it fails the e2e's `G1`.
  Deleting is the user's alone, never the tool's: in the app, with the token (`pageDeleteRoute`), never by the pages' cookie.
  `search`: `search.go`, the Desk's own transcript (`transcriptFile`, no other) read into memory on from where it stopped
  (`lineReader`, `topicIndex`'s too), its keys masked as it is read (`mask`).
- `agent_prompt` watches the worker (herdr's waits on a closable no-deadline connection, `herdr.Client.Wait`) and wakes
  the Desk with `[yoicks] <worker>: <from> → <to>`. A watch outlives the worker's end (until its pane goes, its
  worktree is removed, a newer prompt, Stop or a Clear with no handover), so a turn it takes up on its own wakes the Desk
  too (`resumeQuiet`); the watches are saved and re-armed after a restart.

## Security

- **How a Desk runs** is its desk.json's `billing`, `command` and `tools` (`desk.OrchestratorDef`), each on its own; the
  docs' `reference/config.md#desk-run` has what each does. What holds (`headless_run_test.go`):
  - `AnyBilling` alone skips the billing checks below (`checkBilling`, `Refused`'s variables, the init's `apiKeySource`);
    the env allowlist stays, so a key of the PC's reaches neither kind of Desk.
  - A `Command` is what every run goes through (`command`), `--version` and `auth status` too, so a key it exports is
    found; one exported for the session alone is by the child's own answer to `initialize` (`checkAccount`: its `account`
    names the plan, 2.1.349–2.1.358, and comes before the init). An `ANTHROPIC_BASE_URL` or a header it sets shows nowhere. Trap:
    its own flags go before the bridge's arguments, an `--mcp-config` in the `=` form: after them `auth status` refuses
    it, and `hasMarker` looks for the bare word.
  - With `Tools` the child gets none of yoicks' (`r.tools` false: its MCP server has `approve` alone) and the init must
    report exactly these, each later init none more, and permissions not turned off. A command can add tools by itself
    and nothing else would stop them: never loosen that check.
- Any other headless orchestrator stays on the Claude subscription (fail closed): its child's env is an
  allowlist (HOME PATH USER LOGNAME SHELL LANG LC_* TZ TMPDIR, TERM=dumb, then the entry's env; never
  `HERDR_*`, which would make herdr's hooks report it as a pane, nor a billing variable; only the claudelive test
  adds to it, `extraEnv`), and its argv
  never has `--bare` or `--dangerously-skip-permissions`. An entry env with `ANTHROPIC_*`,
  `CLAUDE_CODE_USE_*` or `AWS_BEARER_TOKEN_BEDROCK` is refused, and so is one with `HOME` or
  `XDG_CONFIG_HOME` (the checks, the account and the chat read the bridge's home) or a relative `CLAUDE_CONFIG_DIR` (the
  child would take it from its dir, the bridge from its own); before each start `claude auth status
  --json` must say `authMethod: claude.ai` with a subscription (only those two fields are read or
  logged: the output has the account's email), and no settings file it reads (the account's, the
  dir's `settings.json`/`settings.local.json`, the managed one) may set such an env or `apiKeyHelper`
  (auth status misses those); the child's first init must say `apiKeySource: none` and exactly its
  tools, with the yoicks MCP server connected, else it is stopped. The orphan scan kills only a
  claude carrying the bridge's marker (its group only when it leads one); any other claude on that
  session is left alone (409).
- The headless MCP listener is loopback-only (`127.0.0.1:0`, never the configured bind), opened at
  the bridge's start. Each request needs its orchestrator's bearer (compared with
  `subtle.ConstantTimeCompare`; anything else is a 401), written only into its 0600 mcp.json; go-sdk
  also refuses a non-localhost Host. Its tools reach only that orchestrator's Claude account, as the
  CLI's do; no shell, and every other permission is denied without asking (but the Desk's own tools', asked).
- What a Desk sends an agent goes through `deskText` (headless_wakeups.go), in `prompt`, the one place `agent_prompt`
  and `agent_start`'s task reach herdr's `agent.prompt` (`agent_start` checks its task before it starts a worker too):
  control characters (C0, DEL, C1) taken out but line breaks and tabs, as they would act as keys in the agent's input;
  a text whose first non-space character is `!` (Claude Code's shell escape) refused, and so is one starting with `/`
  but `deskSlashCommands` (`/exit`, the one the rules name), each refusal saying why. The CLI's `agent prompt` is a
  shell's, which can do as much itself: not checked.

## Tests

- **Flows** (`headless*_test.go`, beside their pure tables) run on `tools/fakeclaude` (stream-json, scripts by message
  text, MCP calls through go-sdk's client; built once per test binary, `fakeClaudeEnv`) and fakeherdr's World (the
  agent calls, a worker's script via `OnPrompt`, `StallAfter`; it records `notification.show`); never a real Claude.
- **Time** is a `fakeherdr.FakeClock`, the runner's (`clock`) and the World's waits alike: a test moves it on (`pass`,
  `Advance`) and never sleeps for a timer; fakeclaude's `hang` and `hold` go on at a SIGUSR1 (`release`). The WS
  watches' polls (`server.clock`) and the herdr client (`herdr.Client`'s `clock`) take one too. A test waits for the
  PC notifications in flight with `server.bg` (a `bgGroup`, not a sync.WaitGroup: a turn's end may start one during
  that wait); `startBridge`'s cleanup waits for it too, before the temp dirs go. Only real-process deadlines
  (`stopChild`'s signals, write deadlines), herdr's socket deadline (`TestCall`) and `record-wire`'s bridge (a process
  of its own: it waits for the requests each operation was recorded with, not a fixed settle) stay on the real clock.
- **The real Claude** only in `headless_live_test.go` (`//go:build claudelive`; CI only vets it; run it when Claude
  Code changes, as it uses the weekly quota; when and how: development.md):
  `go test -tags claudelive -count=1 -run TestClaudeLive -v ./internal/app`. It uses the test-only
  `extraArgs` (haiku) and removes only its own `~/.claude/projects/<slug>/`; its `mcp_failure` item (the bearer revoked
  mid-session) passes on the `mcp_call` warning and prints Claude Code's tool_result (2.1.322: `MCP server "yoicks"
  rejected the Authorization header in its config …`). The canary (`scripts/claude-canary.sh`, its test `claude_canary_test.go`)
  writes `<state>/canary.json`, which `checkClaude` reads at the start and each minute (state `claudeCheck`).
- **The fake API** (`CLAUDE_LIVE_API=fake`, `tools/fakeapi`) is reached through `ANTHROPIC_BASE_URL` in the test-only
  `extraEnv`, added after the env allowlist (never set in production); the login is a made-up `claude.ai` credentials
  file in a temp `HOME`, so the billing checks run unchanged. It checks the plumbing, never a model's behaviour (the
  canary's job). `scripts/claude-matrix.sh <version>` runs it, with internal/question's `TestClaudeTUI`, on any
  version; CI's `claude-matrix.yml` (its comments: the jobs, the bot PR and issue, where the App's secrets live).
- **The supported versions**: `claude-versions.txt`, embedded by `claude_versions.go`; the workflow and the canary
  script read it with grep, so only version lines and whole-line `#` comments (`parseVersions`). A Desk outside it gets
  a `version` warning (`versionWarning`), alerted once per session; its account's workers outside it (their
  transcript's newest reply, `transcript.LastReply`) one `worker_version` warning (`checkWorkerVersions`), never
  alerted. Nothing is refused. Tests never depend on the list's content: fakeclaude's default version is the newest
  listed (`-ldflags -X main.defaultVersion`), and the rest swap in a list of their own (`withVersions`).
- The `mcp_call` warning doesn't read Claude Code's error text: the MCP middleware notes the
  `_meta["claudecode/toolUseId"]` of each `tools/call` (`served`), and an `is_error` yoicks tool result for an id never
  served failed before reaching the bridge. fakeclaude names its calls the same way (`mcpfail` fails one unsent).

## Open follow-ups

- **Headless on macOS**: no `/proc`, so no orphan scan (a child an earlier bridge left isn't found),
  and no Pdeathsig (only the shutdown ends a child). The same `sysctl` would fix the first.
