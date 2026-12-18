# internal/app

The server and the headless orchestrators: one package, as they share the server's state, split into files by domain.
The detail of a domain's routes is in its package's CLAUDE.md: the question routes (`question.go`,
`question_answer.go`) internal/question's, the crit routes (`crit.go`) internal/review's, the schedules'
(`scheduler.go`) internal/schedule's, the config and Desk routes (`desks.go`) internal/desk's, the to-do routes
(`todos.go`) internal/todo's, the activity routes (`activity.go`) internal/activity's.

- `routes.go` — the API as a table (`routes`: method, path or pattern, handler; the first match serves, none is a
  404; the token checked before any `/api` one; `httpapi.Secure` first sets every answer's security headers,
  `httpapi.Security`: `AppPolicy`, the app's CSP, `script-src 'self'`, no object, base or frame ancestor, with styles,
  images, connect and the manifest left open, `nosniff` and `Referrer-Policy: no-referrer`; a review's puts its own CSP
  over it; the tests' `headerCheck` wraps `startBridge`'s handler and fails any answer without them, or with two values;
  a Desk-scoped token (`yoicks desk-token`: httpapi's `NewDeskToken`, its hash in the Desk's state/ read at each request)
  goes to `desktoken.go` instead, whose `serveDesk` lists all it reaches (its Desk's slice of `/api/state`, `deskSlice`;
  the transcripts of `hl:<desk>` and of agents `account.OfPane` puts under its account, `deskReads`, a file found
  outside that account's projects none, `deskResolve`; its send, `text` alone and no `/` or `!` command) and refuses the rest with a 403 before any handler runs; over WS the client's `desk` gets that slice (deduped
  per client), its Desk's and agents' `agent_status` and alerts (`deskSees`, the account cache), transcript watches
  checked again at each resolve, no `watch_pane`; `dropRevoked`, at the minute's tick, closes the WS of a token
  replaced or revoked), each handler in its domain's file (`panes.go`, `agents.go`,
  `orchestrators.go`, `todos.go`, `activity.go`, `desks.go`, `scheduler.go`, `crit.go`, `question*.go`); `server.go` —
  the server, its wiring and the minute's tick; `alerts.go` — a Desk's alerts, the claude check, a failed deploy; `ws.go`
  — WS (state pushes, per-client pane + transcript watch); `serve.go` — the bridge process (`Version`, which
  `scripts/release.sh` sets, and `ConnectHint`, the CLI's too). A pane's `pane.get` and its live screen's read are
  internal/herdr's `pane.go` (`GetPane`, `ScreenRead`, `AppScroll`)
- **Headless orchestrators**: every Desk
  runs as the bridge's own child, `claude -p` over stream-json. `headless.go` (its process in `headless_child.go`, the user's messages and the outbox in `headless_outbox.go`, its
  questions in `headless_questions.go`, its workers' wake-ups in `headless_wakeups.go`, each part's rules pure beside it:
  `outboxStep`, `outboxEnd`, `asking`, `undeferred`, `wakeHold`, `watchStep`): one `headlessRunner` per
  such entry (start with the billing checks and the orphan scan; send, also mid-turn; interrupt as a
  `control_request` (it ends the pending question and those on their way, their `question_route` warning with them),
  no answer in 2 s → kill + `--resume`; it answers with the user's last message, `restore`, once, when no turn has
  ended since it was sent (`hlChild.sent`: set by `Send`, dropped when a turn or a local command ends; so nothing for a wake-up's turn the user wrote nothing into; one written mid-turn that
  Claude Code runs as the next turn isn't given back once the turn it was written in has ended); the user's messages (`writeTo` with a
  `SentMessage`: a send, a deferred answer) are written with a uuid and kept in its `outbox` (state `headless.outbox`) from the
  write until `outboxLinger` (10 s, for the chat's transcript watch) after Claude Code is done with them (`lifecycle`, from
  `command_lifecycle`; a child's support is decided at its start from `--version`, `lifecycleSince`), the chat drawing each
  after the transcript's items until the log has had one with its id, across resets, a hidden line's too (`ChatLog.tsx`'s
  `Outgoing` and `taken`: `queued`, a darker bubble over a clock and `Waiting — …` in words, or `Not sent` with Resend, Copy, Dismiss; the change said once in the log's live region); one its child ends holding unstarted
  (`outboxEnded`: a crash, Stop, Clear, the bridge's stop), or cancelled after it started with no line in the transcript
  (`inTranscript`: an interrupt overtook it, Stop's too) unless Interrupt gave it back (`given`), is `undelivered`, saved in
  `session.json` until `POST …/undelivered {id, resend|dismiss}`; stop = interrupt, close stdin, 1.5 s, SIGTERM
  the group, 0.5 s, SIGKILL; clear = a fresh session; a crash restarts with `--resume` after 2/10/30 s
  (a session without a transcript, i.e. no message yet, can't be resumed: it begins again under its id; one in
  another project dir of its account counts, as Claude Code resumes it from there),
  more than 3 in 10 min = `error`; the bridge's shutdown stops them in parallel within `yoicks stop`'s
  5 s, Pdeathsig as the backstop). `headless_stream.go` is pure: a stdout line → status, completionSeq,
  usage, warnings (unknown events, unreadable lines, the init check). Its state's `paneId` is
  `hl:<name>` while the child runs; the pane/agent routes and `watch_pane` refuse `hl:` (404 /
  nothing read), only the transcript route serves it (`resolvePaneTranscript`'s head). Saved in
  its Desk's `state/session.json` (`{sessionId, wanted, watches, completionSeq, model, usage}`: the count goes on across restarts, a phone's seen-done is keyed on it; the usage, since Claude Code sends a `rate_limit_event` only once a figure changes or at a child's first answer, is shown again from the start, Clear keeping its limits, a limit dropped from the view once past its `resetsAt`). Its
  model: each child gets an `initialize` control request at its start, whose answer lists Claude Code's `/model`
  choices (state `headless.models`; the answer also has the account's email: only `models` is read); `POST …/model`
  switches a running child in place with `set_model` (refused mid-turn; Claude Code applies it from the next turn),
  `POST …/reload` (`Reload`: its child stopped and started again on its session (`--resume`; one with no message yet begins
  again under its id), so it reads its rules as they are; between turns only, and not within `reloadQuiet` (0.5 s) of its
  last output, which it waits out first: a message queued behind a turn starts its own right as that one ends, the status
  reading done for that instant; unlike Stop and Start it keeps the watches and the workers' generation, as a crash's restart does; Claude
  Code reads CLAUDE.md and its imports at each start, a resumed session's too, and loads no `@` import from outside the
  directory in `-p`: both checked live on 2.1.322),
  `POST …/compact {focus?}` writes `/compact` between turns (refused mid-turn or with a question open; the stream's
  `status`/`compact_boundary` give state `headless.compact`, the context left comes from `get_context_usage`, as
  `post_tokens` lacks the system prompt; a local command's result is no completion; the chat shows `[yoicks] compacted` at the transcript's boundary, its id the
  line's uuid, which the stream's `compact_boundary` carries too (checked in 2.1.332's source), so the context it left is
  kept by it in state `headless.compactions`, the last `maxCompactions` (20), saved in session.json, Clear empties it;
  `[yoicks] compaction failed: <why>` at a failed one's output, a system `local_command` line, `compactFailure`);
  the bridge compacts a Desk early by itself (`autoCompact`, looked at from `broadcastState`, so at every stream line,
  herdr State change and outbox change; the pure rule `autoCompactDue`): its last turn's context (`ctxTokens`) past
  its `auto_compact` (desk.json, 150k by default, `applyAutoCompact`, read and given under one lock at the minute's look and as a Desk save answers, one that changes nothing too), done or idle for
  `autoCompactQuiet` (1 min: a message written right after a reply never waits behind it; a one-shot clock timer looks
  again, never a poll), no compaction running, no question of its own, nothing queued (wake-ups, outbox entries not
  `taken`), none of its account's agents nor its watched panes `working`, nor one whose account isn't looked up yet
  (`deskWorking`: blocked, idle and done don't hold it), once per finished turn (`autoTried`: a try refused before its write, `errNoLongerDue` among them, gives it back). It writes `/compact
  autoCompactFocus` (what the Desk goes on from, one line), on its own goroutine (`compact` → `writeGated` →
  `broadcastState`'s lock), which looks again with the write gate held (`workersWorking`, `queued`, the turn); its
  quiet is counted from its child's start too, never across a Stop; its record is `HeadlessCompaction.Auto` (the chat's
  `Compacted automatically`), its activity event `auto_compact` (written, not yet done: the divider says how it went)),
  and each start passes the saved choice as `--model` (the list's `default` entry is left out: the Desk offers the
  models themselves, the default's as its id when no other entry offers it). Without one, `--resume` keeps the model the session last ran on (2.1.322), not the settings' default, so the model in effect (`headless.activeModel`) comes from Claude Code: a
  `get_settings` request at each start (`applied.model`), `set_model`'s answer and each turn's init. Its limits are also read from a `get_usage` request (`skip_behaviors`) at each start and each turn's end: 5h, 7d and `rate_limits.model_scoped`, the per-model weekly ones (Fable's), as state `usage.scoped` (the stream's `seven_day_overage_included` window is only in answers from that model, 2.1.322; an answer without `model_scoped`, from its cache, changes nothing). its Desk's `state/mcp.json` (only the
  bridge writes it, `--mcp-config` in the argv) is the marker that tells its own orphan from a user's
  `claude --resume`. Warnings also go out once per session and kind as WS `orchestrator_alert`, ntfy
  and herdr's `notification.show`; its working→done and →blocked go out as an agent's do, as
  `StatusChange{PaneID: "hl:<name>"}` (WS `agent_status`, ntfy) and `notification.show` (never for
  `wc-` names). `headless_tools.go`: the child's MCP server (go-sdk, streamable HTTP on its own `127.0.0.1:0`
  listener; a bearer per child in its mcp.json, new at each start, revoked by Stop and Clear, so a
  call from an old child reaches nothing; an admitted call binds to its child's epoch, new at each
  start, Stop and Clear, and a watch or question it registers once that child is replaced is
  refused; the workers' generation, which a restart keeps, is separate). Its tools
  are the CLI's orchestrator commands as functions (`overview`, `agent_get`, `agent_read`, `agent_prompt`, `agent_start`,
  `worktree_remove`), confined to the account its child runs under (`agent_start`, and `agent_prompt` re-tasking a worker,
  also take a `purpose`: one line in the user's language, internal/worker's `purpose.go`, by pane id in `<state>/agent-purposes.json`, sent as
  state `purposes`, dropped once its pane has no agent, after it was seen with one or a minute on; the CLI has none, as it can't reach the
  bridge), and `todo`, its Desk's to-do list for the user (internal/todo/CLAUDE.md); `approve` is the child's
  `--permission-prompt-tool`: AskUserQuestion becomes state `headless.pending` (answered by
  `POST …/answer`: several questions show one at a time, a step each above them (`#headless-prompt-steps`, a radio group: its header, on two lines at most and then cut short, the one on show in full in the line above, ✓ once it has an answer, none past the first without one) and Back/Next under the options, each keeping what it was given until the last one is answered, so an earlier one can be changed; the panel's "Type something." is a question's own answer (Enter on a PC: its Next/Send, as the composer's), its "Chat about this" opens a field of its own under it (Enter on a PC: its Send; Escape, or the option again, closes either field), whose `/send` names it (`question`): written, then the question refused with Claude Code's words; the composer is locked while a question is open, its draft, quote and images as they are (nothing but a sent message empties it: a Reply or an Ask is a quote beside the draft, and what was written about a question that went unsent goes after it, `addToDraft`); `/send` without it while a question is open or on its way is a 409 `question_pending`, unwritten; `…/answer {chat}` refuses it alone), held open with progress (its tool_result in the stream while it is still pending: Claude Code gave the call up on its own, its MCP idle limit as a machine wakes from a long sleep, never telling the bridge; `onLine` then ends the question and the call, so a late answer is a 409), anything
  else is denied unasked. A question can be put off (`…/answer {defer}`, the panel's Answer later: `Defer`): its AskUserQuestion is refused with
  `deferredMessage` (which says by itself what to do, as rules.md does), so the turn goes on, and it moves to state
  `headless.deferred` (saved with the session: kept across Stop and restarts, dropped by Clear; asked again, it is the open one, not kept
  twice). There `…/answer {answers}` still answers it, as the user's message (`deferredAnswer`: `> Question: <question>`, the answer under it; Send's
  refusals, so 409 while another question is open) and `{dismiss}` drops it (`[yoicks] deferred question dismissed by the user, no answer will come: …`).
  The wake-ups wait in the bridge behind an open question (written, Claude Code would hold them unseen), looked at each `wakeCoalesce`: once it has been
  open `deferAfter` (1 min) the bridge puts it off itself (`scheduleWakes`), so news never stands behind a question the user isn't at; sooner, an answer
  given right away would find a turn that went on without it. A message of the user's never puts one off: the composer stays locked while one is open.
  The web keeps one panel per question, keyed by its id (`HeadlessQuestions`: the ones put off, then the open one), so one put off under the finger stays as
  it is; put off, it comes as a line above the composer (`⏳ Later: …`, `data-deferred`; no ids, which are the open one's), locked as that line while another is open, and counts in Needs you. `agent_prompt` watches the worker (one goroutine, herdr's waits on a
  closable no-deadline connection, `herdr.Client.Wait`) and wakes the orchestrator with `[yoicks]
  <worker>: <from> → <to>` (names and status only, 3 s coalesced); a watch outlives the worker's
  end (until its pane goes, its worktree is removed, a newer prompt, Stop or Clear), so a turn it
  takes up on its own (a background task's event, the user in its pane; not a `done → idle`, a look)
  wakes it too, once that end has held 10 s (`resumeQuiet`: a flap wakes once); the watches are saved and
  re-armed after a restart. Every Desk gets rules.md as bundled; what it gets is pinned by internal/desk's `orchestrator_test.go` (`TestOrchestratorGolden`). `tools/fakeclaude`
  (built as `claude`; `YOICKS_CLAUDE_BIN` points the bridge at it) stands in for Claude Code in
  tests and checks, MCP calls included. A Desk starts no child until its Start (or a restart of the bridge while it ran:
  its saved `wanted`).

## Security

- A headless orchestrator stays on the Claude subscription (fail closed): its child's env is an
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
  CLI's do; no shell, and every other permission is denied without asking.
- What a Desk sends an agent goes through `deskText` (headless_wakeups.go), in `prompt`, the one place `agent_prompt`
  and `agent_start`'s task reach herdr's `agent.prompt` (`agent_start` checks its task before it starts a worker too):
  control characters (C0, DEL, C1) taken out but line breaks and tabs, as they would act as keys in the agent's input;
  a text whose first non-space character is `!` (Claude Code's shell escape) refused, and so is one starting with `/`
  but `deskSlashCommands` (`/exit`, the one the rules name), each refusal saying why. The CLI's `agent prompt` is a
  shell's, which can do as much itself: not checked.

## Tests

- Headless orchestrators' flows (`headless*_test.go`, beside their pure tables; the live test is below) run on `tools/fakeclaude` (stream-json,
  scripts by message text, MCP calls through go-sdk's client as Claude Code makes them) and
  fakeherdr's World, which answers the agent calls (`agent.get/read/prompt/wait`, a worker's script
  via `OnPrompt`, `StallAfter`) and records `notification.show`; never a real Claude. Their time
  is a `fakeherdr.FakeClock`, the runner's (`clock`: its restarts, coalesced wake-ups, delivery
  window, silence and question checks) and the World's waits alike: a test moves it on (`pass`,
  `Advance`) where real time would pass, and never sleeps for a timer; fakeclaude's `hang` and
  `hold` go on at a SIGUSR1 (`release`). The WS watches' polls (`server.clock`) and the herdr
  client's reconnects, debounces and agent.list retry (`herdr.Client`'s `clock`) take one the same way, and a test waits
  for the PC notifications in flight with `server.bg` (a `bgGroup`, not a sync.WaitGroup: a Desk's status change
  starts one whenever its turn ends, which may overlap that wait); `startBridge`'s cleanup waits for it too, before the temp dirs
  go (a save's look at the schedules writes their records there). Only real-process deadlines (`stopChild`'s
  signals, write deadlines) and herdr's socket deadline (`internal/herdr`'s `TestCall`) stay on
  the real clock, and so does `record-wire`'s bridge, a process of its own: comparing, it waits
  for the requests each operation was recorded with, not a fixed settle, and the two WS watches
  run beside the rest on bridges of their own. The client scenarios (internal/herdr) run the client on a
  FakeClock kept at the real time's pace (`runScenario`), which a scenario may jump over a long
  wait (`Client.Jump`: ack-timeout's 10 s). fakeclaude is built once per test binary (`fakeClaudeEnv`).
- **The real Claude** only in `headless_live_test.go` (`//go:build claudelive`; CI only vets it):
  `go test -tags claudelive -count=1 -run TestClaudeLive -v ./internal/app` runs `claude` itself
  through the runner (haiku via the test-only `extraArgs`, the personal account, throwaway dirs,
  fakeherdr), about six turns, and prints `PASS|FAIL <item> <detail>` for plan §8's items plus
  `mcp_failure` (the bearer revoked mid-session: Claude Code 2.1.322 says `MCP server "yoicks"
  rejected the Authorization header in its config …`); `CLAUDE_LIVE_OUT` gets `{version, ok,
  failed}`. It removes only its own `~/.claude/projects/<slug>/`. Run it when Claude Code changes
  (it uses the weekly quota). `scripts/claude-canary.sh` (its
  test: `scripts/claude_canary_test.go`, fake `claude` and `go`) runs it from the linked checkout
  for a new version or after 24 h and writes `<state>/canary.json` (`{at, version, ok, failed}`), its last line saying
  whether that version is listed (below);
  `install` writes the hourly user timer, which the user enables; config `"canary": false` stops it.
  The bridge reads the file at its start and each minute (`checkClaude`):
  state `claudeCheck`, a `canary` warning on the Desks while it failed, the version warning
  tells it, and a failed check alerts once (`orchestrator_alert` with no name, ntfy,
  `notification.show`).
- **The fake API**: `CLAUDE_LIVE_API=fake` runs the same test on no account, on any Claude Code version: `tools/fakeapi`
  (httptest, loopback) answers as the model by the messages' content (a call with tools is the main loop's, one
  without a side call; SSE with the `anthropic-ratelimit-unified-*` headers, HEAD `/api/hello`, count_tokens; anything
  else a 404 in its request log, which the test prints), reached through `ANTHROPIC_BASE_URL` in the test-only
  `extraEnv` (added after the env allowlist, as `extraArgs` is to the argv; never set in production), the login a
  made-up `claude.ai` credentials file in a temp `HOME`, so the billing checks pass as they are. Beside plan §8's items:
  `compact`, `no_unknown_events` (every line a known event with its fields), `lifecycle` (each message written with a
  uuid ended, from `lifecycleSince`) in both modes, and `rules_loaded` (the test Desk's rules.md mark in every main-loop
  request) in the fake one. `scripts/claude-matrix.sh <version>` downloads a version's binary from npm (its sha512
  checked, cached in `~/.cache/yoicks/claude/<version>/`) and runs it, with internal/question's `TestClaudeTUI` (a
  worker's question in the TUI), under `unshare -rn` (loopback only) where it can; 2.1.331–2.1.341 pass headless in
  about 5 s each. CI's `claude-matrix.yml` runs it on the last 10 published versions, nightly (the runner's AppArmor
  userns restriction lifted, so offline too), and on the listed ones; its summary marks the listed versions and says
  whether the list should change (`scripts/claude-versions.sh weigh`: a failing one of the last 10 flagged, never dropped),
  and its `pr` job (only on main, nightly or by hand) opens, updates or closes the one PR from `bot/claude-versions`
  that makes it so (`… pr`: main's latest commit with the proposed list and fakeclaude's `defaultVersion` its newest),
  as a GitHub App (one made with GITHUB_TOKEN would start no CI): its two secrets are the `claude-versions` environment's,
  which only that job names, so the jobs running npm's binaries never have them, and its token, minted per run
  (`actions/create-github-app-token`), has this repository's contents and pull requests only. The `issue` job (the only
  one with `issues: write`, never on a PR) keeps the one issue labelled `claude-versions` for what no PR says (`… issue`:
  a failing version while the list needs no change, or the change when no PR was made, and why).
  It checks the plumbing, never a model's behaviour (the canary's job).
- **The supported versions**: `claude-versions.txt` (`claude_versions.go` embeds it; the workflow and the canary script
  read it with grep, so only version lines and whole-line `#` comments, `parseVersions`): the last 10 published that
  passed the matrix on both surfaces (one list for Desks and workers), older ones dropped. A Desk on a version outside
  it gets the `version` warning at its start and its init (`versionWarning`, worded apart for one newer than the list,
  one older, one between; the last check's result with it), alerted once per session as the others; its account's
  workers on one outside it, by their transcript's newest reply (`claudeReply`, `transcript.LastReply`: the line's
  `version`), the minute's `checkWorkerVersions`: one `worker_version` warning naming each (`workerVersionWarning`),
  shown only, never alerted (it stands as long as they run), kept across a start or Clear. Nothing is refused. Tests
  never depend on the list's content: fakeclaude is built with the newest listed version as its default
  (`-ldflags -X main.defaultVersion`), the stream tests' init carries it, and the rest swap in a list of their own (`withVersions`).
- The `mcp_call` warning doesn't read Claude Code's error text: the MCP middleware notes the
  `_meta["claudecode/toolUseId"]` of each `tools/call` (`served`), the stream model reports each yoicks
  tool's result, and an `is_error` one for an id never served failed before reaching the bridge.
  fakeclaude names its calls the same way (`mcpfail` fails one without calling).

## Open follow-ups

- **Headless on macOS**: no `/proc`, so no orphan scan (a child an earlier bridge left isn't found),
  and no Pdeathsig (only the shutdown ends a child). The same `sysctl` would fix the first.
