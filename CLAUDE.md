# herdr-yoicks

herdr plugin: a bridge server (one Go binary, `yoicks`) that translates the herdr
unix-socket API into HTTP/WebSocket, plus a mobile-first PWA it serves. Lets a phone monitor
and control every coding agent running in herdr. herdr itself is never
modified — everything goes through its public socket API.

## Architecture

```
phone (PWA: web/src/*.ts → built by Vite to web/dist)
  │ REST /api/* + WS /ws (bearer token)
bridge (Go: cmd/yoicks + internal/*, web/dist embedded; binds 127.0.0.1:8390)
  │ ndjson over $HERDR_SOCKET_PATH
herdr server
```

`internal/model/` is the shared kernel, standard library only and no I/O: `types.go`, the State, the client state and
the WS messages, `Rpc`, the JS-string helpers; `state.go`, pure snapshot/event → normalized State (unit-tested); every package names them `model.*`. `internal/transcript/` reads Claude Code's JSONL session transcripts for the chat, over model alone:
`normalize.go`, pure JSONL line → TimelineItem[] (`NormalizeLine`; unit-tested, I/O-free), and `transcript.go`, a
session's file resolved (`Resolve`, confined to the projects roots) and tailed (`ReadTail`, `ReadFrom`).
`internal/question/` answers a pane's dialog by its keys, over model alone: `keys.go`, pure, Claude Code's
AskUserQuestion dialog read off a screen (`parseAsk`) and the next key toward an answer (`askNext`); `answer.go`, the
open question among a transcript's items (`Open`), an answer checked against it (`CheckAnswers`) and typed in
(`Drive`, over the caller's read and send and a `Clock`); `prompt.go`, pure, a permission prompt's `ParsePrompt` and
`PromptIdentity`, kept in step with web/src/questions/prompt.ts; `ghost.go`, pure, `DropPromptGhost`. `internal/herdr/` is
herdr's socket API, over model alone: `client.go`, one request per connection (`Call`; `ErrNoAnswer` once it went out
and herdr closed without an answer) and the `Client`, a persistent event subscription that keeps a State current, with
reconnect, on one actor goroutine (`Wait`: a request with no deadline, for herdr's waits); the git context it lacks
comes from its caller's `Enrich` and `Resolve`. `internal/account/` is whose a process, a pane or a dir is, over model
alone: `account.go`, an account = a claude process's `CLAUDE_CONFIG_DIR`/projects (`OfPid`, read from /proc through a
`grep` of the named variables only; `OfPane`, the pane's foreground process group leader's; `OfDir`, what `direnv exec`
exports there, `DirenvVar`; `Own`, the nearest `claude` ancestor's; `Env`, the env that starts one; `PaneCache`, a pane →
answer cache re-checked each ttl, the State's accounts and its panes' models), and `codex.go`, the Codex home a worker runs on
(below). `internal/gitx/` is git, over model alone: `worktree.go`, the git context herdr omits (esp. the branch),
resolved from a workspace's path via `git rev-parse` into a TTL cache (`Refresh`; `Enrich` reads it, so model's state.go
stays pure; bridge's `withWorktrees`, serve.go, gives both to the herdr client) and a new worktree's place
(`PlaceWorktree`); `git.go`, `Run`, `Top`, `OriginDefault` and `NewerRef`, the review's. `internal/fsx/` is the files the
web UI edits, over model alone: `save.go`, `SaveText` (below), `MkdirIn`, and `WriteIn` (a Desk's file: 0600, its dir made only in
one that is there; `WritePrivate`, any file 0600 through a temp file); `object.go`, `Object`, a JSON object edited as
written. The domains a Desk keeps state of are packages of their own, each its own `Logf`: `internal/schedule/` (a Desk's
schedules, below; the `Runner` asks the bridge through func fields: `Up`, `Queued`, `Queue`, `Drop`, `Alert`, `Go`),
`internal/todo/` (the to-do list, `Store`, and its PRs, `prs.go`) and `internal/activity/` (the activity log, `Log`),
over model, fsx and, for todo's notes, activity. `internal/desk/` is the Desks' files and the bridge's configuration, over
model, account, fsx and schedule, its own `Logf`: `config.go` (`Config`, `OrchestratorDef`, `LaunchProfile`, `Load`,
`ConfigFrom`, `Tighten`, `DataDir`, `DefaultStateDir`, `ParseProfiles`, `BillingVar`, `OrchestratorDef.Refused`),
`desk.go` (a Desk's dir, below), `orchestrator.go` (`EnsureDir`), `rules.go` (`Rules`, `SaveRules`, `RulesRev`),
`view.go` (`DiskConfig`, `RestartKeys`, `View`) and `edit.go` (`ConfigEdit`, `Save`); its refusals are
`*model.LifecycleError`s, which bridge's thin routes (`desks.go`) answer as they are. `internal/review/` is a diff review in
crit, over model, account, fsx and gitx, its own `Logf` (below): `review.go` (`Reviews`: `New`, `Open`, `Views`, `Dismiss`,
`StopAll`; its rounds), `job.go` (`Job`, `PRJob`), `messages.go` (pure: a round's message), `proxy.go` (`Serve`: its page)
and `worktree.go` (a PR's review worktree). `internal/worker/` is the agents in herdr's panes, over model, account, desk,
gitx, question and transcript: `lifecycle.go` (`Start`, `Stop`, `Rename`, `Clear`, `CreateWorktree`), `deliver.go` (a
task delivered: `PromptTaken`, `TakeUp`), `own.go` (the agent commands confined to one Claude account: `OwnPane`,
`StartOwn`, `RemoveWorktree`), `overview.go` (`Overview`), `exit.go` (`CloseFinished`), `purpose.go` (`PurposeStore`),
`profiles.go` (`PaneProfileStore`) and `suggestions.go` (`GhostFree`), below. `internal/httpapi/` is the HTTP layer that needs no server: the bearer token
(`auth.go`), the JSON answers, error envelope and request bodies (`json.go`) and the web UI's files (`static.go`).
`internal/notify/` is an agent's status change told: the WS `agent_status` message and the optional ntfy POST.
`internal/cli/` is the commands (below). The rest is in `internal/app/` (one package: the server and the headless
runners, which share it; per decision 1 of the refactor, split into files, not packages):

- `question.go` / `question_answer.go` — a blocked worker's question, and its answer by keys (`internal/question`).
  `GET /api/panes/:id/question`: the last AskUserQuestion of the pane's own transcript (`resolvePaneTranscript`'s)
  while no tool_result answers it (`openQuestion`, `question.Open`), only while the State has the pane blocked; `{id:
  ""}` otherwise (the web reads the screen then: a permission, Codex, no transcript here). `POST
  /api/panes/:id/answer` (`{id, answers}`, `{id, chat}`, or a screen prompt's `{prompt, press, text?}`) types it into
  the dialog: `question.Drive` reads the screen, `askNext` (pure, over `parseAsk`) gives one key for what it shows (an
  arrow, a digit, n, Enter, or text pasted by `pane.send_input`), it goes (`pane.send_text`), and the next is decided
  once the dialog's part of the screen has changed and held still (`settle`). The dialog is read to the hint under
  Chat about this (a preview or notes may hold the hint's words) and counts only read whole (`shows`: Chat about
  this, and with previews the Notes line); done is the dialog gone. A screen not showing the transcript's question,
  a tab its keys didn't move to (`expect`: the PC answered), a field holding other text, a review listing other
  answers, or a key not shown within 2 s stops it: 409 `question_changed` with `step`; ≤ 60 keys, 15 s. One answer
  per pane at a time (`server.answering`, `/input`'s press too: 409 `answer_in_progress`; `/input`'s other input and
  `/scroll` are refused while one types). Chat about this's text, and a prompt's, go once the agent's turn has ended
  (`tellAfterTurn`: `agent.get` each 250 ms on the server's clock until idle/done, blocked under another
  `state_change_seq` than before the keys being a new question, which takes none; then `worker.PromptTaken`, deliverTask's
  prompt and take-up, only to an agent of the account the pane had as the answer began, `worker.OwnPane`). Its log
  lines have ids and counts, never an answer. `internal/question` is tested on `testdata/ask-dialog` (2.1.332's dialog
  as captured, its questions made up; the web's prompt tests read its permission screens too) and on a model of the
  dialog drawn from the keys typed so far (`fakeAsk`); the routes on fakeherdr's `Pane.Screen` (`World.Typed`)
- `routes.go` — the API as a table (`routes`: method, path or pattern, handler; the first match serves, none is a
  404; the token checked before any `/api` one), each handler in its domain's file (`panes.go`, `agents.go`,
  `orchestrators.go`, `todos.go`, `activity.go`, `desks.go`, `scheduler.go`, `crit.go`, `question*.go`); `server.go` —
  the server, its wiring and the minute's tick; `alerts.go` — a Desk's alerts, the claude check, a failed deploy; `ws.go`
  — WS (state pushes, per-client pane + transcript watch); `serve.go` — the bridge process (`Version`, which
  `scripts/release.sh` sets, and `ConnectHint`, the CLI's too). A pane's `pane.get` and its live screen's read are
  internal/herdr's `pane.go` (`GetPane`, `ScreenRead`, `AppScroll`)
- `internal/worker`'s `lifecycle.go` — pure start/stop/rename/clear/create-worktree orchestration over an
  injected herdr `rpc` (unit-tested, I/O-free like worktree-resolve's injectable git). Uses herdr's own
  `tab.create`/`pane.split`/`agent.start`/`agent.prompt`/`pane.close`/`agent.rename`/`agent.get`/`worktree.create`;
  agents launch only from a
  named `launch_profiles` entry (never a caller-supplied command; the profiles are config.json's, which Settings edits
  too). agents.go and panes.go wire the routes
  (`POST /api/agents`, `DELETE /api/panes/:id`, `POST /api/panes/:id/rename`, `POST /api/agents/:target/clear`).
  The web UI starts no agents (orchestrators do); `POST /api/agents` stays for scripts and e2e's
  Tier 2 setup. Every new worktree (API, `yoicks agent start --worktree`) goes
  next to its repo as `<repo>-wt-<branch>` (`gitx.PlaceWorktree`), so a
  parent-dir `.envrc` (e.g. the Claude account per org dir) covers it; herdr's own default dir wouldn't.
  Every shell it opens for an agent (tab, workspace, a Clear's split) has Claude Code's prompt suggestions off
  (`suggestionsOff`, suggestions.go).
- `internal/worker`'s `suggestions.go` — Claude Code's prompt suggestions: a greyed next prompt in an empty input line, which a text
  read shows as typed. `suggestionsOff` puts `CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION=false`
  (`promptSuggestionVar`: Claude Code's own variable, over its `promptSuggestionEnabled` setting) under the caller's
  env; a new worktree's pane gets none (herdr's `worktree.create` takes no env), so its agent has them until a Clear.
  `question.DropPromptGhost` takes one out of a screen read: the dim run ending its input line (the last `❯` line
  right under a `──` rule), found in an ANSI read of the screen's bottom; the last line of the text read equal to that
  line, under a rule too, loses it (a past message with the same words stays), all else stays.
  `GhostFree` makes that one `ghostReadLines` (20) ANSI read, only where the text has a `❯`, for what
  an orchestrator reads of a screen: `agent_read`, `overview`'s `screen:`, a failed start's `screenTail`. The CLI's
  `agent read` is herdr's output as is.
- `internal/account/codex.go` — the Codex home (`CODEX_HOME`, default `~/.codex`: Codex's login) a worker of the `codex` kind
  (a launch profile's `argv[0]`) runs on, one per Claude account: the caller's `CODEX_HOME` (a Desk's `env`;
  the CLI: its nearest `claude` ancestor's environ, as `account.Own`), else what direnv exports in the dir
  (`account.CodexHomeFor`, pure). With neither, only the default Claude account starts Codex (on `~/.codex`); any other is
  refused rather than left on that login. Refused too where direnv sets another one, and for a new worktree whose
  direnv doesn't set it (herdr gives a worktree no env). `worker.StartOwn` passes it as the new tab's env and, once the
  agent is up, compares the process's (`account.PaneHomes`: account and Codex home from one `pane.process_info`); a worker
  of another kind gets the caller's in its new tab too, unchecked (for a `codex` it runs itself); Clear
  carries the old agent's over (`account.WithCodexHome`). A pane's account stays its `CLAUDE_CONFIG_DIR`'s, whatever agent
  runs in it. Checked live on Codex 0.160/0.172: a missing `CODEX_HOME` dir is an error (never a fall back to
  `~/.codex`), Codex's app-server daemon and herdr's hooks (`herdr integration install codex`) are per Codex home.
- `internal/desk`'s `desk.go` — a Desk's own dir, `<data>/desks/<name>/` (`OrchestratorDef.Desk`,
  0700): `desk.json` (what its config.json entry once was, but its name and env) and `env.json` (its env), each 0600,
  `state/` (`session.json`, `mcp.json`, `todos.json`, `schedules.json`, 0600; `StateFile`), `backups/` (`desk.json/`,
  `env.json/`, `local.md/`) and `orchestrator/`, its orchestrator's cwd (`Dir`). The dirs of `desks/` with a `desk.json`
  are the Desks (`readDesks`, a name `nameRE` takes; in config.json's `desk_order`, the rest by name); what
  reads a config sees them as config.json's `orchestrators` were (`withDesks`: desk.json's keys, the dir's name, env.json
  for its env), so `ConfigFrom`, `Schedules` and the view read them unchanged, and a Desk whose files can't
  be read gets `unreadable` for its env: `OrchestratorDef.Problem`, its Start refused (`Refused`), its schedules run
  none and keep their records. What goes in a Desk makes only a dir in one that is there (`fsx.MkdirIn`: `fsx.WriteIn`, the
  orchestrator's cwd, the rules' save), so a Desk taken out (`remove`: its dir moved to `<data>/removed/<name>-<time>/`
  by the `PATCH /api/config` that takes it out, once stopped) isn't made again before the restart, and a Start or a rules
  save of it is 409 `gone`; one deleted by hand has its child stopped at the minute's look (bridge's `stopGoneDesks`).
  `Prepare` (Serve, before `Load`) makes the bridge's default a Desk where data has none. The orchestrator's
  Claude Code project dir may be under an older cwd's slug: `--resume` goes on in it (`hasTranscript`)
- internal/httpapi's `auth.go` / internal/notify — token, agent-status fanout + optional ntfy; the config is
  `internal/desk`'s `config.go`
  (it also parses `launch_profiles`, `ParseProfiles`, merged over built-in defaults)
- `internal/desk`'s `view.go` (bridge's `desks.go` the routes) — config.json and the Desks for the app's Settings. `GET /api/config` (`View`): the files' values (not the
  running bridge's), read as the bridge reads it, with `notify_url` as its scheme and host alone and an env variable
  other than `CLAUDE_CONFIG_DIR`/`CODEX_HOME` as its name alone; `listen` is what the bridge listens on now and where
  each came from. The bridge reads the file at its start only: `RestartKeys` compares the running `Config` with the
  file's (`host`, `port`, `notify_url`, `orchestrators`, `launch_profiles`; `public_url`, `canary` and the
  Desks' `schedules` are read by what uses them; a label that is only the name counts as none, so the entry a schedule's
  save makes for the default Desk isn't a change), looked at each minute and on each read of the config, and sent as state `configStale` (an
  edit by hand shows too; none while the file doesn't parse). `POST /api/bridge/restart` takes them up: `Serve` ends as
  on a SIGTERM (the orchestrators stopped, their `wanted` kept), then `syscall.Exec`s `selfExe serve`, so the pid (the
  pid file's), the log and the environment (herdr's plugin dirs) stay, and the Desks that ran are resumed (a stop asked
  for while it ends wins: no exec then, or `yoicks stop` would have signalled an image that is gone). An answer is built
  from one read of the files (`DiskConfig`: config.json and each Desk's two, the rev over them all, `revOf`), so its rev, its values and its keys speak of the same content. Refused
  where the app couldn't follow or the bridge couldn't come back: a file that isn't a JSON object (it would start on
  its defaults), a changed host or port, a binary that is gone.
- `internal/desk`'s `edit.go` (`Save`; bridge's `configPatch` decodes the body, logs and tells the PC) — `PATCH /api/config {baseRev,
  canary?, publicUrl?, orchestrators?, launchProfiles?, schedules?}`: the only keys the app can set (`DisallowUnknownFields`: never `host`, `port` or `notify_url`). `publicUrl` is where the connect
  QR sends the token (`publicURLError`: http(s), no user, no `?` or `#`; stored as the bridge reads it), and its save is
  told on the PC with the address. The Desks are edited as config.json's `orchestrators` once were: `readDeskTexts`
  lays them into the file's object as entries (desk.json's members under the dir's name) and their env by name,
  `apply` edits them, and `splitDesks` takes them back out, each entry its Desk's desk.json, its env its env.json (one
  taken empty is written `{}`: a save never deletes), their order config.json's `desk_order`; each through `fsx.SaveText`
  with its own rev and its Desk's `backups/`, a new Desk's written in a dir of another name, then renamed (one there that
  is no Desk: 409), env.json before desk.json, config.json last. A Desk entry's `env` is the changes to its other
  variables, by name (`envEditError`: a value sets one, null takes one out, one not named stays; setting what a Start refuses, `Refused`, or what never
  reaches the child, `TERM` and `HERDR_*`, is refused, taking one out never; nothing else, `PATH` and a proxy neither:
  the token is the boundary, and it already reaches a shell): a value goes in and no answer, log line or notification
  has it (`notes` names the variables). `launchProfiles` is the changes to `launch_profiles` by name, as `env`'s (an argv
  sets one, its entry's other keys kept; null takes it out, a built-in one its own again): no program is refused
  (`profileEditError` keeps only an entry the bridge reads, under any name the file may have: argv[0] one word, one
  line per argument, none empty; `builtin` in the view is a built-in one the file doesn't set).
  The file is edited as it is (`fsx.Object`: an object's members in their written order, each value kept as written), so
  what the form doesn't know stays where it was: other keys, an entry's other env (whose values never leave the bridge),
  entries the bridge ignores (after the Desks), the order of everything; then re-indented and saved through `fsx.SaveText`
  (the file's rev, a backup in `<state>/backups/config.json/`, never a symlink). `orchestrators` is every Desk in order
  (`check` says what the bridge would otherwise drop silently, a label counted in characters; the two paths are set in a
  fixed order; a path already naming the same directory stays as written; a save that changes nothing writes, logs and
  tells nothing;
  one this save takes out of the file while it runs is a 409 `running`; an entry's `repos`, its usual repositories, all of them or left as they are, are
  read by the app alone, through `GET /api/config` (absolute, `OrchestratorDef.Repos`), so no restart key); `canary` on is the key's absence, off `"canary": false`, as the script
  greps it. A save is logged by its keys, told on the PC (`notification.show`, never for a preview's `wc-` Desks), and
  followed by `checkConfig`, so the State's `configStale` and Settings' banner say what needs the restart.
- `internal/schedule` (and bridge's `scheduler.go`) — a Desk's schedules (its config entry's `schedules`, read each minute: no restart; the
  guide page is `site/docs/*/guide/schedules.md`). Its `schedule.go` is pure: the fields and their rules
  (`Fields.Check`, for the file and the app alike; `Parse`, a Desk's list as written), the times (`when.next`: `at` HH:MM, or `every` n minutes from
  midnight or `between`'s start, on `days`, in `tz`, else the PC's), a check's lines (`checkLines`), what is new
  (`newLines`: what the last look that answered didn't have, and what an earlier run held back; a line gone from a look is forgotten), what the Desk gets (`dataLines`: 20 lines,
  4 KB, each `[yoicks] > `, data) and the wake-up (`message`: never `[yoicks] <word>: …`, the chat's worker
  notice). Its `runner.go` runs them from the minute's tick (bridge's `lookSchedules` reads the files, `desk.Schedules`, and
  `Runner.Look` runs them: every due run decided first under its `mu`,
  the soonest due first, then each on its own goroutine, `checkSlots` commands at a time, one run per schedule,
  `inflight`; `lookSoon` after a save; a file that doesn't parse runs none and keeps the records; the State's list,
  `Views`, is the last look's, so `newServer` takes the files' (`TakeDefs`, nothing run) before the first) on its own time (`Runner.Now`): the check is the schedule's `command`, alone,
  one line or a script (8000 bytes), through `/bin/sh -c`, or, starting with `#!`, from a 0600 temp file on that line's
  interpreter as Linux splits it, its path in a failure's line read `script` (one alert) (`check.go`'s `runCheck`: home dir, the bridge's env plus `YOICKS_BIN`, its own binary, its own process group, killed at 30 s and once it is
  done, 64 KB read; exit 0
  is the answer, anything else a failure, retried 1…30 min and alerted once per error a day, as is a run that panics: `execute` recovers, the bridge goes on); the app sets it too
  (the token already types into panes: it is the boundary). A check's first look (a new `command` or `wake_on`:
  `target`) takes what is there as told. The wake-up goes into the runner's queue only while the Desk is meant to run
  (`queueSchedule`, its `Queue`), is marked told once written (`onWoke`, `Written`, under the runner's lock, so a look, which
  never holds its `mu` across a hook, finds it either queued, `hasWake` (`Queued`), or marked; neither: a Stop or Clear dropped it,
  run again; a schedule turned off takes its own back, `dropWake` (`Drop`)). A stopped Desk is never started: an `at` waits
  for its Start (12 h, the latest day only), an `every` skips (one whose window closed meanwhile waits for it to open);
  6 wake-ups an hour per Desk on their own (Run now isn't held, and sends all its check gives now, a first look's too, new or not, a new_lines one's each line once); past 20 new lines, the rest come at the next run. Records in its Desk's `state/schedules.json`; state `orchestrators[].schedules` (`{id, enabled, nextAt, last}`),
  `GET /api/config`'s `orchestrators[].schedules` and `timezone`, `PATCH /api/config {schedules: {desk, list}}`
  (`SchedulesEdit.apply`: by id, keys it doesn't know kept; the PC is told which got a new command), and
  `POST /api/orchestrators/:name/schedules/:id/run`, Run now (while the Desk runs; it answers with the result). The app's
  sheet is `schedules/Schedules.tsx` (Settings' Desks → Schedules, and the Desk's warning line's Open while one's last run failed;
  over the pure `schedules.ts`; a sheet as Rules', `historySheet`):
  the list (when, what it did last, a switch saved at once) and one schedule's editor (uncontrolled text inputs; a 400
  under the field it names, `fieldError`; Run now only as saved; Wake the Desk first: Every time, or Only when a check
  finds something new, which shows the check's command (⤢ opens it over the whole screen, `CheckEditor`: unwrapped, Tab types spaces, a
  history entry of its own over the sheet's) and Something new is, a new line by default, kept typed while
  hidden; under the instruction, an example of the wake-up as typed, `wakeExample`), each save the Desk's whole list over the rev it was
  read at; Add from template…, beside + Add a schedule, is a menu of its templates, each opening a new one's editor
  filled for that Desk (a menu up takes Escape, not the sheet: sheet.ts): the bridge's,
  `schedule.Templates` (GET /api/config's `orchestrators[].templates`, so their words stay out of the
  cold open's budget; built in: To-do watch, a `#!/bin/sh` script whose comments say what `"$YOICKS_BIN" todo-status <desk>`, its last line, does, every 60 minutes, waking on new lines).
- `internal/activity` (and bridge's `activity.go`, what the server notes) — a Desk's activity log, which the app's topics list reads (what moved since the user looked): its Desk's `state/activity.json`, the newest
  500 within 7 days, with the user's last look (`seen`: one for every device). Noted where each thing happens
  (`activity.Log.Add`: its lock taken last, the State it changes sent on its own): the bridge's start (`deployed` or
  `restarted`, `buildOf`), a watched worker's change (`tell`, with its `[yoicks]` line), another agent of the account gone
  blocked (`noteBlocked`) or ended (`noteEnded`, from `broadcastState`), an answer typed from the app (`noteAnswer`), the
  to-do list's changes, a schedule's runs (those finding nothing, in a row, one event, counted in place: `count`), the Desk's question, and
  its posts' topic summaries (`activity.Reports`, read off its stream: the PRs a worker opened, say; `topic` the post's slug, an older thread line's read too). `GET
  /api/orchestrators/:name/activity` (`?before=<id>`), `POST …/activity/seen {id}`; the State's `orchestrators[].activity`
  is `{last, seen, seenAt}`. The web: `activity.ts` (the Desk on show's newest page of events, read as it mounts and again
  whenever `last` changes, one read at a time; `topicNews`, pure: each topic's newest event, by its `topic`, else its
  worker's, the user's own answers and to-do ticks left out; `markSeen`), which `topics/Topics.tsx` reads (below: its dots).
  The Recent activity view (a PC's right pane, a phone's Activity tab) was taken out on 2026-12-07; the log and its API
  stay
- `internal/review` (and bridge's `crit.go`: the routes, `critTarget`, `deliverReview`) — a diff review in crit
  (github.com/tomasz-tomczyk/crit), only where `crit` is on PATH at the bridge's start
  (state `crit`): `POST /api/crit {paneId}` (`crit --no-open` in the agent's checkout, `gitx.Top` of its launch cwd) or
  `{desk, url}` (a to-do's github.com PR: in a checkout of its repo among herdr's
  workspaces, `PRJob`'s `checkoutsOf`, by its origin's last two parts, the one on the PR's branch first, `prRefs` (gh: its two
  branches, a fork's never on one here), with `crit --no-open` as an agent's (a stacked PR's with `--base-branch` its base,
  `Job.Base`, not in its key); with none on it (two stacked PRs in one worktree), a worktree of the bridge's,
  `reviewWorktree`: `<checkout>-wt-review-<n>` next to the first checkout (`reviewWorktreeDir`), made at the start with
  `git worktree add --lock --reason <owner>` (`Reviews.owner`, of its state dir: a preview bridge's isn't
  production's), or one a review of this bridge left taken (`ownWorktree`: that lock, clean, detached, at its top, of that
  repository; anything else there, a symlink, the user's, another bridge's, refuses it untouched; one whose dir was
  deleted by hand, still in git's list under that lock, has its entry removed first); one PR's at a time
  (`wtBusy`: one still ending refuses a new start); detached at the branch's latest commit, `reviewTip`: `gitx.NewerRef`, after
  `git fetch --no-write-fetch-head origin +refs/heads/<b>:refs/remotes/origin/<b>` (a single-branch clone's too), the
  local branch where it has origin's (a worker's unpushed commits), else origin's (behind or apart: a stale branch of that
  name, a PR rebased elsewhere); a fork's `refs/pull/<n>/head`; reviewed against the PR's base as `gitx.NewerRef` gives it;
  released at its end (`releaseWorktree`, after a move on its way: unlocked and removed, never with changes nor where the
  review only joined a daemon). git is cut short with a SIGTERM (`gitx.Run`), on which it removes its locks. `moveReview` moves it to the
  branch's latest commit (its checkout never cut short) before each next round and once a `comments-changed` on crit's
  event stream has settled (`followComments`, `settle`: a worker's `crit comment` reply, from any dir, or the user's own
  comment; never for a daemon it joined), and crit, which re-reads a checkout at each round and as its page loads (it
  redraws a page's code only then: its `comments-changed` refetches comments alone), moves the comments by its diff. Its page
  shows the commit it shows, `critHeadBar` after the shim, from the proxy's own `/crit/<id>/.yoicks/head` (`heads`: the
  commit crit last read, `noteServed`, at its start, each round and its page's GET /, and `reviewTip`, looked up once a
  minute, `look`), orange while the branch has a later one, with Show the latest, `POST …/.yoicks/refresh` (`moveReview`,
  then a reload); neither counts as the page's activity for the idle stop. Not `crit --pr`: its
  daemon resolves the PR once, its next round only connects, `POST /api/focus` (its stack picker's) moves it but leaves the
  comments where they were but for a search of their text, and `--range` keys the comments by both commits (all hidden
  once moved); all checked live on 0.23.2, review's `crit_live_test.go`, `-tags critlive`. The round's message says to commit on
  the branch, unpushed (a fork's: push), `critNext`; its Approve pushes that branch), or the one running for the same (`byKey`, a PR's by its url, `PRJob`'s `running`; one of that checkout for another pane or item is a 409 `review_open`: one
  review per checkout, as a second crit there would only join it; one whose pane has no agent or whose PR left its Desk's
  to-do list, `critOrphaned`, gives way, `GiveWay`, to the new one). It runs under the pane's
  (the Desk's) account (`account.Env`), refused where `account.OfDir` says another, with none of crit's own `CRIT_*`
  (loopback, no public or share url, no update or integration check). crit's first stderr line says where it listens
  and whether it `Started` a daemon (its pid) or joined one (`critStartRe`). Its page is proxied under `/crit/<id>/`
  (review's `Serve`, before the static files): Host rewritten to crit's (its DNS-rebinding check), our cookie and the
  bearer dropped, `/api/share*`, `/api/auth/*` and `/api/shutdown` refused, and `critShim` put first in its page's
  `<head>`, as crit's UI fetches `/api/…` from the root (fetch, XHR, EventSource; an `<img>` it writes with a root path
  isn't covered). The app opens it in a tab of its own, which can't carry the bearer (and an installed app's tab may be the
  browser's, another cookie jar): the POST answers `{id, open}`, `open` the page with a one-time code (`rv.Code`, two
  minutes, used once), which the tab's first GET trades for a cookie (`yoicks_crit`, HttpOnly, SameSite=Lax: that GET
  may come as a cross-site navigation, Path `/crit/<id>/`) and a 303 to the page without it. The page shares the app's origin, beside the token in
  localStorage (no other origin reaches the phone: tailscale serve gives one), so it is served with `critPagePolicy`, a
  CSP where only crit's own scripts run (`'self'`, and its page's inline scripts and the shim by hash: no other inline
  script, handler or `javascript:` url); what crit serves of a repository (`/files/`, `/api/`) is never a script type
  (one naming a script, javascript, ecmascript…, or none: text/plain, nosniff), and any other response opened as a page is `sandbox`ed. Its event stream has no read
  deadline (ServeHTTP's 5 min would cut it); the refused routes are matched on the decoded, cleaned path. A start
  waits for crit's `/api/session` (a PR's fetch) and fails with crit's last line if crit ends meanwhile. It goes in
  rounds, as crit's own agent loop (its `/crit` skill; checked live on crit 0.23.2): a round's `crit` client ends at Finish
  Review with 0; with comments open (stderr `approved: false`, and the daemon still answering: a daemon gone before the
  Finish ends its client with 0 too) crit's daemon stays, its page "waiting for your agent" (`nextRound`): the open
  comments are read with `crit comments --json --session <its session>`, crit's handoff for agents, and `deliverReview`
  sends them, `critMessage` (each with its id and replies, then: answer each with `crit comment --session <it>
  --reply-to <id>`, which reaches the daemon from any dir while it runs, never in the chat; leave resolving; never run
  `crit`, `crit share` or `crit push`; `critNext`: in a checkout on a branch the Approve pushes, commit the fixes before
  answering, the hash in the answer, no push till then, as crit's page opens on its Branch scope, the branch's commits
  alone, unless the user picks another; on origin's default branch or a detached HEAD crit has no Branch scope and opens
  on All, so committed or not, and no push, checked live on crit 0.23.2),
  by herdr's agent.prompt (which refuses an agent at a dialog) to the pane the
  review was started on; a PR's to its to-do item's worker by name, else its running Desk's `Send`; an agent only of the
  review's account (`worker.OwnPane`). An agent's comes back once its turn on it has ended (`promptTurn`: agent.prompt's
  edge wait until done/idle on `herdr.Client.Wait`; a stall, `worker.TakeUp`; no answer after it went out, `herdr.ErrNoAnswer`, as herdr
  restarts: the agent looked at, taken if working, at a question or past the completion read before), a Desk's at once (no shell: a worker answers);
  then the bridge runs crit's next_command, `crit --session <it> --no-open` (round-complete: the page shows the new
  round, threads carried forward with their replies), on the same locked thread (Pdeathsig). One no one takes is
  `undelivered` (an id of its own: the review runs on, its next round at once), in the State and
  `<state>/crit-undelivered.json`, until `DELETE /api/crit/<id>` dismisses
  it. It ends at an Approve (`approved: true`: crit's client stops its daemon itself; the agent is told, `critApproved`,
  and where `pushBranch` gives the checkout's branch (a review worktree's: its PR's, not a fork's), not origin's default or
  a detached HEAD, that is
  the go-ahead, unasked: commit what is left, `git push origin <branch>` (quoted where a shell wouldn't take it as it is: `shellWord`), report the hash; no merge, force push or other
  branch or remote), at Stop
  (`DELETE /api/crit/<id>` on one running: its `ctx` cancelled, between rounds too, nothing sent), after `critIdle` (15
  min) with no request in flight (an open page's event stream is one), and at the bridge's stop or restart (`StopAll`);
  `ended` then tells the daemon its first client started `/api/shutdown?pid=`, as `crit stop` does; one it joined is
  never stopped, nor hands anything over: its own crit gets the review. Its lines in bridge.log (`critLogf`) carry their
  time, which the log's other lines don't, and its start's its crit session, port and daemon pid (or that it joined one),
  so a review id can be traced to crit's daemon. State
  `critReviews`: those running, then those no one took (one of no configured Desk shows on the first one). The web: `review/Review.tsx` (`openReview`: the tab opened in the
  tap, then sent to `open` once the POST answers; a pop-up blocker's: the link opened then, else a toast), from an agent
  row's menu, a pane's ⋮ (`AgentMenu`'s `paneId`) and a PR to-do item's menu, which while one runs show `ReviewMark` and
  Open review / Stop review; one no one took is on its Desk's warnings (`chat/DeskBar.tsx`'s `UndeliveredReview`: Copy, Show,
  Dismiss); `sw.ts` passes `/crit/` through. Tests run the test binary as a fake crit (`tools/fakecrit`, which review's and bridge's tests call from their `init`).
- `internal/desk`'s `rules.go`, over `internal/fsx/save.go` — the files the web UI edits. `fsx.SaveText` is the save every one of them
  goes through: the file replaced whole, only while it still has the rev the editor read (the first 16 hex of its
  SHA-256; `fsx.ErrChanged` with what is there now otherwise), what it replaces kept in `<state>/backups/<file>/` (a Desk's local.md: `<Desk>/backups/local.md/`; 0600, named
  by the time and its own rev, the newest 20), the file itself 0600 after it, whatever it was (a Desk's env is in
  its Desk's env.json; `desk.Tighten` also makes a looser config.json, Desk dir (0700), desk.json or env.json private at the bridge's start and each minute, logged). The new text is written and synced to a temporary file
  first, then the file is looked at, backed up and renamed over, so only that one small write stands between the look and
  the replacement (an edit by another program in that instant is lost: closing it needs that program's part); a file that
  wasn't there is made with a link, never over one made meanwhile. What isn't a regular file is neither read nor
  replaced (`fsx.ErrNotRegular`): a symlink would lead the read to whatever it points at, a pipe would wait for its writer. `desk.EnsureDir` makes a missing
  `local.md` with an exclusive create, so it never writes over a save.
  `rules.go`: a Desk's rules (`Rules`, `SaveRules`; bridge's `rulesRoute` the route), `GET /api/orchestrators/:name/rules` (`{local, rev, editable, builtin}`: its `local.md`, and
  the bundled rules.md, which every Desk gets as it is) and `PUT` `{text, baseRev}` (UTF-8, 64 KB, LF, a final newline; 409
  `conflict` with the file as it is; the log gets the byte count, never the text). No request carries a path: the
  file is its orchestrator's `local.md`, the name checked against the configured ones (a `local.md` the user made a
  symlink reads as not editable, empty: its target is never read).
- `internal/cli` (`cmd/yoicks` is its main: `cli.Main`) — plugin entrypoints: serve (the bridge) | run |
  start | stop | status | qr, plus the agent commands, for any agent in a pane (a Desk has the same
  as its MCP tools): `overview` (read-only text summary of the other agents; internal/worker's
  `overview.go`), `agent get|read|prompt|wait|start` and `worktree remove`; and `todo-status <desk>` (`todostatus.go`, over internal/todo's `prs.go`, a
  schedule's check of a Desk's to-do list, so not account-confined: the list is the user's file; its github.com PRs in
  one `gh api graphql` call, the URLs as variables, 1 point for 30). `todo-status` (the To-do watch template's) prints only
  the items that may be out of date (`statusLines`), by id and worker, never the text the Desk may reword:
  `MERGED|CLOSED|UNREADABLE <url>`, `OPEN <url>: <why>` (`todo.PRInfo.NotReady`: draft, changes requested, conflicts, CI
  failing; nothing while unknown or pending), and for an item with a worker and no PR `ENDED` once no agent of that name
  runs under the Desk's account (`runningAgents`: herdr's agent.list, `account.OfPane`, an account it can't tell counting as running; herdr failing fails the check).
  `agent start` gives the new tab the caller's account as env (`account.Env`), so workers need no direnv;
  it refuses only where direnv positively reports another account, and a `--cwd` outside a git checkout (`gitx.Top`)
  unless `--outside-repo <why>` says why (the `agent_start` tool's `outside_repo`): a worker's work is in a repository,
  where its diff and its PR are reviewed (crit), never a folder above repositories. It also marks that tab's shell
  `YOICKS_WORKER=1`: once a marked pane's agent exits and its shell is back in the foreground, the
  bridge closes it (internal/worker's `exit.go`, from `broadcastState`; never an unmarked pane, nor the only pane
  of a linked worktree's workspace, which `worktree remove` closes with the worktree, nor one whose agent
  ended as the `agent_start` tool sent its first task: `leftOpen`, a failed start, told with the end of
  the screen from before the send, `screenTail`). All of them are
  confined to the caller's Claude account (`internal/account`: an account = the agent process's
  `CLAUDE_CONFIG_DIR`/projects, read from /proc of the pane's foreground process group leader; the
  caller's = its nearest `claude` ancestor's; a dir's = `direnv exec` with our own account/direnv
  vars stripped; unknown = refused). get/read/prompt/wait shell out to the herdr CLI on the resolved
  pane id after the check. Talks to the herdr socket + transcripts directly, never the token.
  The commands' bodies are internal/worker's and take the account (and the rpc) as arguments — `worker.Overview`,
  `worker.OwnPane`, `worker.StartOwn`, `worker.RemoveWorktree` — so an orchestrator's MCP tools use them too;
  the CLI passes `account.Own()` and prints.
  herdr's `agent.start` RPC answers before the agent's process exists (the shell is still in the
  foreground), so `agent start` waits for `agent.get` to report the detected agent before
  checking the started agent's account.
- `web/src/main.tsx` (index.html's entry) starts `app/App.tsx`, the SPA shell, and draws it into
  `#app` over index.html's static first paint (the same topbar, banner and `#screen`): hash routing
  (`routes.ts`, pure `resolveRoute`, rendered by `app/routing.tsx` into `app/shell.ts`'s state; each route render gives the screen and its topbar a new key,
  so they mount afresh; `#/pane/<id>` opens the pane in `app/AgentDrawer.tsx`, Mantine's Drawer, over the
  screen it was opened from, `view.paneBackRoute`, which stays as it is: a Desk with its view suspended, resumed as it was on close (`suspendPaneView`/`resumePaneView`: no new view, no
  flicker); a sheet from the bottom on a phone, at 1024px and up in the middle of the main column, as Settings' dialog
  (the same Drawer, placed by style.css: up to 1200px wide, `--sheet-gap` of the dimmed screen around it); a Claude pane opens on its chat,
  its terminal only when chosen for it, remembered per pane for the app's life (pane-view's `chosenView`);
  `#/settings` likewise opens Settings in `settings/SettingsSheet.tsx`, Mantine's Modal, centered at 1024px and
  up, the whole screen on a phone, a Desk under it running on; one overlay at a time, `isOverlay`),
  `nav.ts` (`openAgent`: a click on an agent's name (a notice's, a chip), its drawer on a phone, on a PC `focusInHerdr`, herdr's
  `pane.focus` (the PC's herdr switches to it); `openWorker`, a worker's name in a Desk's chat or on a to-do item:
  (`deskChatShown`: that Desk running on screen, nothing over it) the chat filtered to its topic, else (none, or filtered to it
  already) `openAgentNamed`; `showAgent`, a row menu's Show here (a phone's Open), is the drawer; `go`: overlay → overlay replaces the history entry, so Settings from a drawer
  takes its place; `closeOverlay`: back to the entry under it when it was opened on it,
  `view.paneOverBase`, else a replace (opened afresh, a notification's with the app closed or a reload, it has no screen
  under it: `showBase` draws an empty one, never a Desk, whose view would run beside the drawer's, and it closes to `#/desk`,
  the default Desk); ✕, the dimmed screen, Escape with no other layer over it and the
  phone's Back close it), the topbar (each screen fills its three slots), the connection dot and the
  reconnect banner, the SW's `navigate` message, visibilitychange's global part (the watch, the
  open pane's OS notifications, seen done), `visualViewport` → `--app-height` and the startup (token,
  WS, first `/api/state`, a 401 → the token screen). Under it: `api.ts` (token, REST; a 401 →
  callback), `store.ts` (State, WS link, `view`, seen done, kept tasks; subscribe/emit), `drafts.ts` (the
  composer's unsent text per Desk name or pane id, in localStorage until sent, a Desk's under `home:<name>` as phones
  have them saved, as the last Desk opened is `herdr_home`; a connected State
  drops those of panes and orchestrators it no longer has), `ws.ts`
  (socket, ping, backoff, state polling, watches) and `notify.ts` (the toast store: short-lived
  results of the user's actions, and the OS notifications; a status push or an alert never
  toasts). Those are `shared/`, with what more than one feature uses; each screen is in its feature's dir (`app/` the shell and its overlays, `desk/`, `chat/`, `questions/`, `todos/`, `topics/`, `schedules/`, `settings/`, `review/`; `types.ts` and `transcript.ts`, the TimelineItem types, stay in `web/src/`, where the contract generator imports them, and the pure transcript readers beside it in `transcript/`): Settings, in two parts (Desks and General: `settings/Settings.tsx`; ⚙ opens it on
  the Desk on screen, `openSettings(desk)` on another or, `+`, the form for one more: `nav.ts`'s `settingsDesk`; another
  Desk is picked with chips on a phone, a list at its left on a PC, `DeskPick`; the parts' hooks `data-part`,
  `data-settings-desk`). Desks: a Desk's Rules and Schedules (`LinkRow`s opening their sheets over Settings; Rules "not
  read yet", Schedules their count or "failing") over its entry of config.json (`settings/DeskSettings.tsx`, below); a Desk the
  bridge hasn't taken up yet has the entry alone. General: this device's notifications and sign-out, the connection, and the
  bridge's own configuration from `GET /api/config`: the keys that are no Desk's, the launch profiles among them. Over both,
  its banner names
  the keys the bridge hasn't taken up and has Restart the bridge…, a confirm that names the Desks mid-turn, then `POST
  /api/bridge/restart`, the button off from a yes until the link has dropped and returned; no button for a changed host
  or port. Its sheet, `settings/SettingsSheet.tsx`, scrolls its body, its header outside what scrolls: Mantine's own layout
  scrolls the whole sheet under a sticky header, and what is scrolled into view, a focused field or a part a shot asks
  for, then lands beneath it; e2e's S2 checks the banner. On a PC it is 980px wide and of a height of its own, its two
  panes (the list, the part on show) scrolling each. The periodic check's switch saves at once,
  the public URL from a field under its row (`PublicUrl`), a launch profile's command from one under its (`LaunchProfiles`:
  one argument per line as typed, no quoting; Add a profile, its name then fixed; one of the file's taken out, a built-in
  one put back; a save over the rev its editor opened on, a conflict keeping the draft);
  ntfy and the address are read only. `settings/Config.tsx` is config.json for both places
  that show it, Settings and a Desk's settings: `useConfig` reads it as it mounts, again when state `configStale` changes
  or the app's own link (`store.wsConnected`) comes back, and after each save; `save` is `PATCH /api/config` over a rev (a
  409 `conflict` toasts and shows the file again), holding the form (`busy`) until the file it wrote has been read, a
  read begun before it letting nothing go and one that fails made again (`owed`, 1.5 s apart: freed on the old file, the
  next change would name its rev and read as one made on the PC); the banner is its `ConfigStale`. A Desk's own entry is
  in Settings' Desks, `settings/DeskSettings.tsx` (`DeskSettings`, keyed per pick: one just added from its form goes on there),
  `DeskEditor` (uncontrolled inputs: label, the two directories; a
  new one's name, which then stays; Move earlier/later, which save the fields too; its env's other variables by name,
  each with Replace and Take out, and Add a variable, saved at once with the fields as typed, the value's field gone
  with the save; Take out of config… after a confirm, off while it runs or is the only one: its dir goes to `removed/`), under Settings' banner, since the bridge reads its Desks at its start. Its saves
  go over the file its fields were filled from (`base`), not the latest read, so a file read in under it meanwhile is a
  conflict; after each the fields are filled again from the file as read (not read yet, it says so: a Desk just added
  isn't "gone"). Escape is the top sheet's own: Settings', a Rules or Schedules sheet's over it, a phone's drawer of Desks (`sheet.ts`'s
  `useSheetEscape`, a stack: only the last one shown takes it; their Modals' `closeOnEscape` off): only with no confirm
  over it, which would else take the sheet and what was typed along, as the agent drawer's. One more Desk is the same
  form with a name to give (`addDesk`, Settings on `NEW_DESK`): `+` after the rail's Desks (a PC's sidebar, a phone's
  drawer of Desks), the no-Desk screen's Add a Desk, Settings' own `+`),
  Token,
  `Pane.tsx` and `PromptPanel.tsx` (`desk/AgentRow.tsx` has an agent's row, `AgentRow`, and its pieces), and on a PC the sidebar beside them, `Sidebar.tsx`: the rail of Desks and the Desk's column
  `DeskPanel.tsx` (a phone has the two in `DeskDrawer.tsx`); `Status.tsx` is an agent's status as they show it (`StatusBadge`, `StatusDot`, a Desk's `StatusCounts`); `Toasts.tsx` draws into `#toast-container` (each toast
  Mantine's Notification; only the toasts take taps, the box too while the stack overflows) and `Modals.tsx`
  (Confirm, Rename and the image preview, all on Mantine's Modal) is portalled into `#modal-root`;
  a pane's ⋮ is a Mantine Menu (`chat/PaneHeader.tsx`'s `AgentMenu`, in its drawer's header, its dropdown in `#modal-root`
  too, over the drawer; at the PC width, `wide`, its first item is Open in herdr: `POST /api/panes/:id/focus`, herdr's
  `pane.focus`, which switches the PC's herdr to that pane; never on a phone, where it would switch it out of sight). An opened
  pane's body is `pane-view.ts` (`createPaneView` → setMode/onState/echo/destroy, one per opened
  pane or Desk: the chat log, the transcript probe, its own WS messages and agent_status, the 3s
  refresh, the pane's visibilitychange, the prompt poll and closing the drawer after an answer, and the chat's pin to its
  end: `pinned` follows appends, images coming in and a shrinking box; a scroll up or an opened tool result past the end
  unpins it, and `Pane.tsx`'s ↓ (`opts.jump`, `toBottom`) shows meanwhile) over `terminal.ts` (`createTerminal`:
  the continuous buffer, fit/pinch, wheel forwarding and fling). These two are the imperative
  engines, and an engine owns only its own DOM subtree: `#pane-view`'s children, an empty
  container React draws and never renders into. `chat/Pane.tsx` draws, around `#pane-view`,
  a Desk's status bar (`DeskBar.tsx`, its topbar's parts too), the composer (`Composer.tsx`: an uncontrolled textarea) and the
  quick keys (`InputBar`), and
  `questions/PromptPanel.tsx` the answer panel pane-view reports (`opts.prompt`: taps, in-flight guard, cooldown, 409). An
  orchestrator's Desk (`hl:<name>`) is the same screen: `findPane`/`markPaneSeen` (`store.ts`) make it
  a pane from its `OrchestratorView` (never in `appState.workspaces`: the lists of
  agents go by those), `api.ts`'s `orchestratorPost` sends its composer, Clear, Stop, ■ and answers to
  `/api/orchestrators/:name/*`, `watch.ts` watches only its transcript, pane-view has no terminal for
  it (the chat, empty until its session's first line) and `PromptPanel.tsx`'s `HeadlessQuestions` answers
  `headless.pending`; its usage and warnings (■, Clear) sit on the status
  bar. `orchestrator_alert` raises an OS notification while hidden (`notifyOrchestratorAlert`; a to-do reminder's tag
  is `#/desk/<name>`, not the Desk's `hl:<name>`, whose done at the end of the turn that checked it would replace it;
  `dismissNotificationsForPane('hl:<name>')` closes both);
  Settings' Connection shows the last Claude Code check; the `[yoicks] …` lines at either end of a user turn render as dim lines (`splitNotices`; a schedule's instruction, its `[yoicks] | ` lines folded in, as one, `ChatItem.tsx`'s `Instruction`: on one line cut to the chat's width, `oneLine`, until a tap shows it as written), the rest as its bubble; Claude Code's own user turn where a turn was interrupted (`[Request interrupted by user]`, `isInterrupt`) marks what it cut short (`transcript/notices.ts`'s pure `cuts`, drawn by `ChatItem`'s `cut`, in a pane's chat too): the user's last message before it (the one ■ gives back) says `interrupted` after its time, as CSS content in the time's own small dim letters (`08:53 · interrupted`: its `data-mark`, `data-cut` the hook; the word alone where no time shows), the last thing said in reply `cut off`, their bubbles a shade lighter and no badge (it must not draw the eye: the chat reads on past it), and the turn itself is a dim `interrupted` line only where the item right over it carries neither mark (found going back past tools and the lines `conversationItems` makes from a tool's result; a `[yoicks]` wake-up's turn has no message to mark); an `agent_start`, `agent_prompt` (`sent to <name>: <the task's first line, cut short>`, or `not sent to <name>: <why>`) or `worktree_remove` result shows as such a line (`conversationItems`), and a worker's name in one is a button that opens its drawer (`chat/Workers.tsx`'s `Notice`; the State's `agent.herdrName`, from `agent.list`, `nav.ts`'s `openAgentNamed`). Its composer
  takes images (+ or paste; `image.ts` scales them to JPEG, the bridge's `imageBlocks` checks them), and beside + the repository its next message is about (`RepoPicker`: Any, its `repos` read from `GET /api/config` as it opens, where its agents are, `agentRepos`; each path a `PathText`, from ~ under the view's `desk`, cut in the middle before its last part, never wider than the menu; its Edit… is `openSettings(desk, 'repos')`: Settings reads it as it opens (`settingsFieldAsked`) and its first form focuses that field, once (a pick of a Desk or of General drops it); kept as `drafts.ts`'s `setRepo`, sent after the quote as `> Repository: <path>`, `transcript/quotes.ts`'s `repoLine`/`parseRepo`, which rules.md reads; dropped once sent), and over it what its latest reply suggests sending next (`SuggestionBar`: rules.md has the orchestrator end a reply with a hidden `<!-- suggest` block, `transcript/posts.ts`'s `splitSuggestions`, which `conversationItems` takes off the chat; pane-view's `opts.suggest` folds `latestSuggestions` into `chat/pane-state.ts`'s per-pane `setSuggestions`; a tap sends one as written, its pencil `addToDraft`s it; anything sent clears them; none while a question is open or it works, which would drop ■ by the bar's height as the transcript caught up); a tap on one, attached or sent, opens it full screen (`previewImage`: its own history entry, so Back closes it). `ansi.ts` — pure ANSI→HTML,
  `transcript/` — pure: the chat's markdown as escaped HTML (`markdown.ts`), a turn's notices (`notices.ts`), a message's
  posts and tags (`posts.ts`), its quote lines (`quotes.ts`), what a Desk's chat keeps (`conversation.ts`) and its topics
  (`topics.ts`), drawn by `chat/ChatLog.tsx` (each item `ChatItem.tsx`'s; the items as React components on Mantine's: bubbles and cards are Paper, the prose
  Typography, a thinking block, a tool result and the answer panel's terminal a native `<details>` (`Disclosure`);
  in a React root of its own on pane-view's `#chat-log`, under its own MantineProvider,
  synchronously, so the engine keeps measuring and scrolling it), `sw.ts` — service worker (built
  into `sw.js` by `vite.config.ts`'s `sw()`). `web/index.html` is Vite's input, `web/public/`
  (manifest, icons: `scripts/icons.mjs` draws them from one mark, by hand, outputs committed) is copied as is, and `web/dist` (`//go:embed all:web/dist*`) is the output: one
  JS and one CSS file under `assets/`, named by content hash (no code splitting: an open PWA would
  ask for a deleted chunk after a deploy). The bridge serves `assets/*` as `immutable`,
  `index.html` and `sw.js` as `no-cache`, and a text file as the best of its brotli and gzip
  copies the client accepts (`vite.config.ts`'s `precompress()` writes them next to it, after
  `sw()`; each encoding its own ETag); `embed_test.go` checks the build, the copies and the size
  budgets (a cold open as sent, brotli; the JS raw). The pattern also matches the committed
  `web/dist-placeholder.txt`, so the Go code builds, vets and tests without a web build (CI's
  bridge jobs have no Node): such a binary has no UI and `Serve` refuses to start (so a start,
  and a redeploy, fails), `embed_test.go` skips (CI's web job runs it with `YOICKS_REQUIRE_WEB=1`)
  and `scripts/release.sh` checks for `web/dist/index.html`
- **Styles: Mantine's components, Tailwind for layout, little hand-written CSS.** `web/app.css` (index.html's one
  stylesheet) sets the cascade layers, lowest first: `theme` (Tailwind's variables), `base`
  (`reset.css`: the element resets, which over Mantine would strip its buttons), `mantine`
  (`@mantine/core/styles.layer.css`, all of it), `app` (`style.css`, over Mantine's baseline body
  rules), `utilities` (Tailwind, scanning `web/src` only; no preflight, as Mantine advises).
  `main.tsx` puts the app under `MantineProvider` with `theme.ts`, dark only (`forceColorScheme`;
  index.html has `data-mantine-color-scheme="dark"` for the first paint). The theme is the app's
  look: style.css's colors as Mantine's `dark` palette and the primary `accent`, 15px text. The
  root stays 16px (style.css sets 15px on the body), so rem is unscaled. Both have the same five
  breakpoints (xs 36em, sm 40em, md 48em, lg 64em = the PC layout's 1024px, xl 80em), in `theme.ts`
  and app.css's `@theme`; `web/src/theme.test.ts` checks them and the colors against the CSS.
  Mantine's portals go into `#modal-root` (the theme's Portal default). Tests render under
  `render.ts`'s `mantine()` (`env="test"`: no transitions, a portal stays in place).
  What is drawn is Mantine's components (Button, ActionIcon, CloseButton, the inputs, Card, Badge, Text,
  Group/Stack, Modal, Menu, NavLink, SegmentedControl, Notification…); where a thing sits (flex, gaps,
  overflow, a width's breakpoints) is Tailwind classes; colors are Mantine props with the theme's names
  (`dark.N`, `accent`, the statuses `idle`/`working`/`blocked`/`done`/`unknown`) or `var(--color-*)` in a
  class. `style.css` keeps the tokens, index.html's first paint (the topbar, the banner, `.loading-spinner`,
  which `terminal.ts` uses too), the engines' DOM (the terminal; the chat's `#chat-log` box, and `.chat-md`,
  which tunes Mantine's Typography for the chat's prose), the toasts' box, the drawer's and the PC grid's
  layout, and the Settings sheet's. The theme makes a button given no size, and an input at its default size (sm; every
  Mantine input has one), 44px tall (`--touch-min`), an input's text 16px (below that iOS zooms in on focus;
  the composer keeps 14px); `theme.test.ts` checks it. What is clicked shows the pointer: a Mantine control by
  the theme's `cursorType`, a `summary` or `[role=button]` by reset.css, a disabled one `not-allowed` (style.css). Mantine's style props (`px`, `c`, `bg`…) are inline
  styles, so they beat any class, a Tailwind `lg:` one too: a value that changes with the width goes in
  classes only. A class (Tailwind's layer, or `app`) beats Mantine's own CSS. Ids stay; the class names the
  tests and e2e select on stay on their elements as hooks without CSS (`agent-row`, `desk-chip`,
  `qkey`, `toast`, `ask-opt`…); a new hook is a `data-*` attribute. Mantine's focus trap focuses in a
  `setTimeout`: `autoFocus` where the focus must be there as it mounts. Tailwind never finds a class written
  right before `${…}` in a template string (`self-end${x}`): leave a space. With no preflight, `border-dashed`
  dashes every side at the browser's default width: dash one edge with `[--tw-border-style:dashed]`
- **Orchestrator desks** (called Homes until 2026-11-30; config.json and the API keep `orchestrators`): each a dir of its own, `<data>/desks/<name>/` (internal/desk's desk.go): its `desk.json` (`label`, `repos`,
  `schedules`) and `env.json`, their order config.json's `desk_order`.
  internal/desk's `orchestrator.go` writes its orchestrator's cwd, `<data>/desks/<name>/orchestrator/` (data = `$XDG_DATA_HOME` or
  `~/.local/share`, + `herdr-yoicks`: `desk.DataDir`) at bridge start and before each start: CLAUDE.md
  (imports rules.md, then the user's local.md, which is created once and never overwritten),
  rules.md (the bundled `orchestrator/rules.md`) and `.claude/settings.json` (agent view off, `disableAgentView`; no
  permissions: its tools are on its command line). Each runs as the bridge's own child (**Headless orchestrators**, below), with the entry's
  `env`, from its Desk's Start (`POST /api/orchestrators/:name/start`); the TUI mode (an agent in a herdr pane) is gone. Without
  any Desk, there is one named `default` (`desk.Prepare` makes its dir). Typically one per Claude account. The state's `orchestrators[]` is built
  from the runners (`clientState`): `paneId` `hl:<name>` while its child runs, `agents` its account's agent panes.
  A fresh app open (empty hash) lands on a **Desk** (`#/desk/<name>`; bare `#/desk` = the one used
  last on this phone, running or not, else the first running, else the first configured). There is always one: with
  none configured the bridge's `default` (`TestNoDeskConfiguredIsTheDefaultOne`), so a first open is that Desk, stopped,
  and one that has never finished a turn (`completionSeq` 0) says what a Desk is over its Start (`#desk-what`). A State
  with no Desk at all, which no bridge sends today, is `routes.ts`'s `none`: `NoDesks` (what a Desk is, Add a Desk, ⚙ in
  reach), not the spinner it was; each State re-routes from it, so the first Desk there is opens. A stopped
  orchestrator's Desk (`StoppedDesk`, no pane) shows its account's agents and **Start** (the only
  Start); its account is its env's `CLAUDE_CONFIG_DIR`, else the default (`headlessRunner.account`). A running one's is the
  pane view of `hl:<name>` in `deskMode` (Stop leaves the Desk stopped; a Clear holds it ≤8s through the gap until its new
  child is back under the same `hl:<name>`) — on a phone its
  topbar (a stopped one's too) has at its left the Desk's square (`desk/DeskDrawer.tsx`'s `DesksButton`, the rail's
  `DeskSquare`: on its corner what waits on the user at the *other* Desks, each Desk's "needs you" count, `todos/Todos.tsx`'s
  `needsYou`: its account's blocked agents, its question, its questions put off, its to-do items due now), then its name
  and state (`DeskTopTitle`), and at its right a running one's Topics (`TopicsButton`, its topics' sheet, with how many were updated since the last look), then "Needs you · n" (`NeedsOpen`: this Desk's count, orange; `To-do · n`, dim,
  while only items due later wait; none at all otherwise); either opens its drawer of Desks (below); then a
  status bar of one row at its right: its usage and model and, while it runs, its ⋮ (`DeskMenu`, its conversation alone: Compact, Reload rules
  while `rulesStale`, Clear, Stop; a stopped Desk has none; ■ is on the chat's typing bubble; those three are `DeskTools`;
  none of them, as on a stopped Desk never run, no row).
  Under the bar its warnings (`HeadlessWarnings`: the bridge's, and the web's own line for the schedules whose last run
  failed, with Open, their sheet); no bar with neither. The drawer of Desks (`desk/DeskDrawer.tsx`, below WIDE_QUERY only:
  App.tsx draws it while there is no sidebar) is Mantine's Drawer from the left, `min(88vw, 368px)` wide (style.css's
  `.desk-drawer`), the whole height, the screen dimmed: the PC's two columns, the rail (`Sidebar.tsx`'s `Rail`, its `pick`
  in place of its links) and the Desk on show's column (`DeskPanel` with `close`: ✕ beside its name, as wide as the
  drawer, an Ask closing the drawer first so the composer is in sight and keeps the focus, `closeDeskDrawer(false)`:
  Mantine's `returnFocus` off); `data-desk-drawer`, no `#sidebar` in it. It is a sheet on a history entry of its own
  (`sheet.ts`'s `historySheet('deskDrawer')`, at the same URL): Back, ✕, a tap on the dimmed screen and Escape
  (`useSheetEscape`: a row's menu open in it takes it first) close it, and leaving for another screen (an agent's Open,
  ⚙, `+`) closes it, Back onto its entry showing it again (an agent answered or closed lands on the drawer it was opened
  from). A Desk picked on its rail is `sheet.move`: `location.replace` to it, the entry marked again, the popstate that
  fragment navigation fires at once let by (`moving`), so the drawer stays open over the new Desk; a close after a
  move only takes the mark off (`replaceState`), the entry being the Desk's now, and Back goes to the Desk before.
  Settings' Desks → Rules opens `settings/Rules.tsx`'s sheet
  (`openRules`; Mantine's Modal as Settings', drawn beside `Modals`, on a history entry of its own at the same URL, so Back
  closes it and no route changes): two tabs, one per file its CLAUDE.md loads, with a line under them on how the two
  combine (Mantine's Tabs with `keepMountedMode="display-none"`: its default, React's Activity, takes the editor's ref
  away while the other tab shows). Your rules: the orchestrator's `local.md` in an uncontrolled textarea and its Preview
  (`renderMarkdown`); Edit / Preview and Save are that tab's alone. Built-in rules: the bundled ones as it gets them,
  read only. What is typed is a draft on the device
  (`rulesDraftKey`: its base rev, a newline, the text) until saved; a save names that rev, and a 409 asks which to keep
  (Overwrite with mine, or Load the PC's: only once what was typed is on the clipboard, else, where the browser has none,
  as over plain HTTP, after Discard mine; nothing is replaced when more was typed while it copied). What is typed while a
  save is on its way stays, a draft on the new rev. A save
  is said in the sheet, never by a toast: one would lie over Save.
  While its child runs on rules from before the file changed (state `headless.rulesStale`: the runner's `rulesRead`
  against `rulesNow`, looked at on a start, a save and each minute, so a hand edit shows too) the sheet offers Reload now,
  and the Desk's ⋮ Reload rules (off mid-turn; `onRulesReload` and `DeskActions.reload`: `app/routing.tsx`'s `reloadDeskFlow`, holding
  the Desk through the gap as a Clear). On a PC (`WIDE_QUERY`, as the sidebar: `theme.ts`'s `useWide`) there is
  no square, no drawer and no Needs you in the topbar (the sidebar has the rail and the column) and the topbar is the
  Desk's header, its state alone (`DeskState`: its name is the Desk's column's), then `DeskTools`; the bar keeps
  only its warnings (no bar without any). The Desk's column (`desk/DeskPanel.tsx`, the PC's sidebar's and the phone's
  drawer's: its needs, `NeedsList`, the blocked agents as `AgentRow`s, its question's line, its posts waiting on a reply
  (`transcript/topics.ts`'s `awaitingReply`, over the chat on show: store.ts's `awaiting`; a tap is `showTodoSource`, × a
  dismissal in localStorage), and its to-do list; then its
  other agents by urgency) has the to-do list (`todos/Todos.tsx` over the pure `todos.ts`: with a mouse (app.css's `mouse` variant, `(hover: hover) and (pointer: fine)` as composer-keys.ts's `DESKTOP_QUERY`, never the width; theme.test checks the two agree) at rest an item has no button (no ⋮); hovered, focused from the keyboard or with its menu open it shows ✓ and ⋯ over its first line's right end (an agent row's `RowIcons` and `RowIcon`s, `shared/rows.tsx`'s, at its x: a box of that line's height, `h-[1lh]`: the row's height stays), and on a touch screen ○ at its left ticks it off instead (`mouse:hidden`), and a finger (the `touch` variant, the rest; `swipe.ts`, pure: `gesture` decides a touch once, a swipe past `SLOP` 10px when at least twice as far across as down, else the list's scroll, `press` still for `LONG_PRESS` 500ms; `swipeEnd`) swipes it right past `DONE_AT` 35% of its width = Done, left = Snooze, Dismiss and More uncovered under it (`shared/RowTouch.tsx`'s `useRowTouch`, an agent row's long press too: the face moved by its style alone, never drawn anew under the finger, which would lose the touch's end and the next tap; a swipe's or a press's touchmoves cancelled by a non-passive listener of its own, so Chrome starts no fling, which would take the next tap (one 300ms after the lift, not one 600ms after) to stop it; its touchend cancelled, no click), or a long press opens `RowSheet` (Mantine's Drawer from the bottom, `data-modal-backdrop`, the menu's actions: both from one `RowAction[][]`, the menu's drawn by rows.tsx's `RowMenuItems`); a tap anywhere else on it opens its menu, in three parts with a divider between each (closing it, putting it off, asking about it): Mark done = `DELETE …/todos/:id`, Dismiss = `…?dismiss=1`, Snooze… = its choices right under it, the menu (or the sheet) staying open (`SnoozeChoices`, a RowAction `panel`, Menu.Items in the menu so the arrows go through them; a swipe's Snooze shows them under the item: presets, `snoozeChoices`, each with the day and time it comes to, `whenLabel`, by the minute's clock while it stays open: a pick is the time shown, a relative one worked out again at the tap where that clock is behind, `pick`; before 05:00 its tomorrow morning is that day's 09:00, `nextMorning`; or Pick a date & time…, a date field and a time of day typed 24-hour, `dayAt`;
  `PATCH …/todos/:id {due}`; not a modal, which would fight the drawer's focus trap); Done, Dismiss and Snooze turn the item into a line saying so (`actionLabel`) with Undo, and the request (`todoRequest`) goes only once `UNDO_WINDOW` (5 s) is over (meanwhile out of every count: `openTodos`, which `needsYou` reads, and the counting components' `useActed`), so an undone done never wakes the Desk: held in the module, not the row (`act`, `usePending`), so a drawer closed or a Desk switched meanwhile still sends it; a sent one keeps its line until the State shows it (`settle`: the item dropped, a snoozed one at its new due or another due set since; not at its answer, nor as its row goes; a drawn row ends it as it draws that State, so not under a finger), a failure puts the item back with a toast; the focus, gone with what was pressed, goes onto Undo and back onto the item), an item due ahead under
  Later until its time, a link shown by its host (a GitHub PR's by its repository and number, `linkLabel`), a worker's name filtering the chat to its topic; its note a dim
  line under its text, cut at two lines, whole on hover and in its sheet; its menu's Show in chat, where the Desk's chat on
  show has the post it came from (`transcript/conversation.ts`'s `todoSource`: the post after its `todo` call, which `conversationItems`
  ties to the call, an Add to to-do turn's quoted post first; `chat/Message.tsx`'s `showTodoSource`: after `close`, as `answerAgent`,
  the chat's `reveal`, a chat filtered to a topic shown whole first); a stopped Desk has them too), dialogue-only chat
  (`conversationItems` hides tools/injected turns, but for questions and worker starts, and shows a message as its posts, `splitPosts`: rules.md has it
  write one per topic, a line of `---` between them with a blank line on both sides, each then a message with its own Reply, Copy and time (and Add to to-do: its line `> Add to to-do: <excerpt>` sent at once, `Composer.tsx`'s `addToTodo`, from which rules.md has the orchestrator add the items); a `---`
  right under text (a heading's underline), `***` and `___` are never a cut; a post's hidden first line, `<!-- topic <slug>
  [(<name>, …)][: <summary>] -->` (rules.md's, on each post about a piece of work, its summary for what the user must know;
  internal/activity's TestReports checks the bridge reads its examples) or an older rules.md's `<!-- thread <name>[, <name>…][: <summary>] -->`,
  `splitThread`, names its topic and the workers it is about: never shown, its topic chips, its workers and its summary on top
  of its bubble, `Workers.tsx`'s `ThreadHead`, each name with its status now (one whose names don't read names nobody, its
  words the summary: a tag alone never vanishes; a summary that is all its post says wraps, never cut); **topics**
  (`topics/Topics.tsx`; a worker's thread, beside the chat or over it, is gone since 2026-12-07: the topic filter took its
  place): the Desk's chat log (`createChatLog`'s `deskName`) publishes its items (`store.ts`'s `setDeskChat`, one at a time,
  emit), `transcript/topics.ts`'s pure `topicItems` files every item (a thread tag's workers are topics too: each the one a topic tag
  last put it under, else its own name; the user's messages by their quote, else by what answers them; `pending`:
  unanswered), `store.ts`'s `deskTopics` once per items, `store.topic` the filter (in memory; the Desk's composer says it was
  read, `> Reading: <slug> — <summary>` after the quote, `topicLine`/`parseTopic` (an older `> Topic:` line read alike): a
  hint rules.md has the Desk weigh, never the message's topic, which its answer gives; its `#composer-topic`,
  `reading #<slug>`, × leaving the next message out); a chip on a tagged post (`TopicChip`) filters the chat in place (`Items`: a `Gap` line per run of the rest),
  and so does a worker's name (`Workers.tsx`'s `useWorker`: the topic of it its item is in, `ItemOf`; nav.ts's `openWorker`,
  a to-do item's too: its latest; filtered to it already, or none, the agent itself,
  `openAgentNamed`), `TopicBar` over it (Show all, Escape; its workers open the agent), on a PC the right pane
  (`TopicsPane`, `#topics-pane`: a third column of `#app` while the Desk on show runs, its list once its chat is on show
  (no column coming and going as a Desk loads), `inert` under an overlay, toasts left of it;
  Everything on top, a pick filters, again shows all, the one on show `aria-current`; its left edge `shared/Resize.tsx`'s
  handle, `PANELS.topics`, 280–560px, 360 by default, under the right pane's old key `herdr_thread_w`; ⇥ folds it to a 44px
  strip, `herdr_topics_folded`, and only then is Topics ▾ in the topbar), on a phone a sheet (a `RowSheet`) from the topbar's Topics (`TopicsButton`, a running Desk's, beside Needs you; a phone's ⋮ has no Topics… since 2026-12-08), each list last updated first (`useNews`: a topic's newest event in the Desk's activity log or its
  latest item, whichever is later) with a dot (`NewDot`, `data-topic-new`) on each updated since the user's last look (an
  event after the State's `activity.seen`; none before a first look), and one on Topics ▾ while any is (a phone's Topics counts them);
  closing the list is that look (`markSeen`: the menu's `onClose`, the sheet's close), so the dots stay while it is open;
  the pane, never closed, has its head's `n updated` for that look (and is it, a Desk's first, as it first shows one never
  looked at), and the topic on show is looked at, on this device alone (`lookAt`, `herdr_topics_looked`: each topic's
  newest event id then, dropped once the Desk's mark passes it);
  while its State says `working` a typing
  bubble at the chat's end, after the outbox (`ChatLog.tsx`'s `Typing`, from pane-view's `showTyping`: three dots,
  `motion-safe`, what it does, `compacting…`, else `latestActivity`, its latest tool by its own name, else `thinking…`, and
  at its end ■, `#btn-desk-interrupt`, the turn's only stop (the bubble 18rem wide whatever it says, the label cut short, so ■ never moves sideways: e2e's H4.place), through `createChatLog`'s `interrupt`: on what it stops, away
  from Send, which a message written mid-turn still takes; Pane.tsx's live region says only that it works), where a
  compaction cut the conversation a divider across the chat (`ChatItem.tsx`'s `Compaction`, from transcript/notices.ts's `COMPACTION`:
  `Compacted · context 64% → 12%`, the figures by its item's id from state `headless.compactions`, set once Claude Code has said
  them; `Compaction failed: …` in orange), nothing over the composer, and a
  composer (a Desk has no terminal: ■ on the typing bubble interrupts, and what the bridge gives back, the message just sent, goes into the composer again: `Composer.tsx`'s `takeBack`, after a draft there, never in its place (a send still on its way is no draft: once sent it is cut from the composer, `afterSend`); its quote the composer's when that has none, its images attached again; focused, to edit and send). `agentCards` (`desk/AgentRow.tsx`) feeds the
  rows and `deskSummary`. There is no list of every agent: each Desk lists its own.
  A Desk's agents are its column's rows, blocked first (under Needs you), then working, done, idle (`byUrgency`; `AgentRow`, with the time; a tap
  anywhere on one (but on its Ask or ↗) opens its menu, as a to-do item's (the shared `useRowMenu`/`ROW_TARGET`/`ROW_CLASS`/`ROW_ITEM`/`RowMenuItems`, in `shared/rows.tsx`; Enter/Space too;
  no button at rest, in every part of the column: with a mouse, while hovered, focused or its menu open, its actions in its time's and status's
  place, at its first line's right end where a to-do item's ✓ and ⋯ end (`RowActions`: one grid cell as wide as the wider of the two, so the
  name never moves or runs under them; `RowIcons` of `RowIcon`s, SVG, as tall as the line, a to-do item's too): Ask (a running Desk's), Open in herdr (↗, a PC's), ⋯ (the row's own
  click); on a touch screen a long press opens the same actions in `RowSheet`, and a swipe left uncovers Ask (a running Desk's) and More (that sheet;
  `useRowTouch`'s `swipe` without `done`: it doesn't go right)): on a PC Open in herdr first, then Show here, on a phone Open, on a running Desk's
  rows Ask the orchestrator (`askAbout`: `agentQuote`'s name, purpose, pane id and status into the Desk's composer, as a to-do item's Ask), and
  Stop agent…, the row's only Stop, which turns the row into its confirm (`StopConfirm`: what stopping cuts off, a working or waiting one's turn
  said so; Keep or Escape sends nothing, the Escape its own: `data-own-escape`, which the drawers' Escape leaves alone, sheet.ts's
  `ownEscape`; Stop sends `DELETE /api/panes/:id`, herdr's `pane.close`, its line then a spinner until the State drops
  the pane, a failure the row again and a toast; no modal: the drawer's ⋮ keeps `Modals.tsx`'s `stopAgentFlow`)). A blocked one is
  the way to its question, answered in its card in the Desk's chat (below), never on the row: Answer… is its one resting button.
  In place of its dim line what it waits on (`waitsOn`): its transcript's open AskUserQuestion (`questions.ts`'s `useQuestion`,
  as the card reads it: how many questions, their headers, the first one), else its screen's prompt (`blocked-prompts.ts`'s
  `usePrompt`, parsed as pane-view's panel does, `rowPrompt`, one with a question only; `isQuestion` tells a question's tab from
  a permission, "Asks for permission", its dashed rules line breaks), both read only while a row or a card shows a blocked pane,
  a pane the State no longer has blocked dropped, so its next wait starts afresh, a read drawn once the last finger lifts
  (`drawn`, `held`) as the list holds still; nothing read: the row as any other's. Answer… is its own click (not the row's
  menu, which has no answers): nav.ts's `answerAgent(paneId, close)` finds the pane's card in `#screen` (no overlay over it),
  calls `close(false)` (DeskPanel's: a phone's drawer of Desks, the focus left where it is) and on the next frame sends the
  card an `answer` event, which clicks its own Answer… (opened, its top at the chat's, unpinned, the first option focused with
  a mouse) or, open already, does the same there, and marks it (`data-highlight`, `HIGHLIGHT_MS` 2 s: an outline pulsing twice,
  style.css's `card-highlight`, unless motion is reduced); no card on show (an agent under Other, a stopped Desk's, nothing
  read): its drawer (`showAgent`). In the Desk's chat a blocked worker has its card (`questions/QuestionCard.tsx`): under its last status notice where that says `→ blocked`,
  while the State has it blocked still (`transcript/notices.ts`'s `lastBlocked`, `Workers.tsx`'s `WorkerAsks`: its pane by
  `agent.herdrName`, nav.ts's `paneNamed`), else, for a blocked agent of the Desk's account that no notice carries, after the
  chat's items (`EndAsks`, before the outbox and the typing bubble). Drawn at the end, it stays there until the wait is over
  (`questions.ts`'s `atChatEnd`), so a notice coming in later doesn't move a card being typed in; under its notice it is only
  while the chat has that notice, so a Clear, a fresh session or a reload without it puts the card at the end: a blocked
  agent of the Desk's account always has its card in a running Desk's chat, once something of its wait is read. What it shows is the pane's
  open AskUserQuestion (`questions.ts`'s `useQuestion`: `GET /api/panes/:id/question` as it turns blocked and every 10 s while a
  card shows it, a first none read again 1.5 s on before it counts), else its screen's prompt (`blocked-prompts.ts`'s
  `usePrompt`), else nothing. A question's card is closed at first (who, how many and their headers, the first one, Answer…,
  Screen); Answer… opens it in place, the chat brought to its top and held (pane-view's `unpin` event: `held`, so reaching the
  end doesn't pin it again until the user's own scroll or the ↓). Open: `QuestionParts.tsx`'s parts, as the Desk's own panel
  (`HeadlessPrompt`): `steps` (and Review among several), every `Option`, a single choice's tap going on (the only question's
  sending), a multiSelect's ticks and Next, Type something an `OwnField` of one `line` (Enter goes on, a phone's too, a newline
  a space), a preview's text in a `<pre>` and its notes field (no Type something there, as the TUI), Review with Edit, Send
  answers: `POST …/answer {id, answers: [{pick, text?, notes?}]}`; Chat about this `{id, chat}`. Its head (`data-card-head`) and
  foot (`data-card-foot`) are `sticky` at the chat's edges (`top-[-12px]`, `bottom-[-20px]`: sticky sits inside the chat's
  padding), no scroll box between them and `#chat-log` (no Mantine Card: its overflow), a field's scroll margins their heights
  (`--card-head`, `--card-foot`, a ResizeObserver), and a field focused on a touch screen shrinks the head
  (`touch:group-has-[textarea:focus]/card:`). A screen's prompt is always open (a permission's No opens a field: `{prompt,
  press, text}`). What a card was given (`questions.ts`'s `useCard`, by pane and question) outlives a close, a redraw and the
  chat drawn anew, until the pane isn't blocked. Sending, "Sending…"; sent, "✓ You answered …" until the State moves it; a 409
  `question_changed`/`prompt_changed` toasts, reads it again and opens it at the step it stopped at. Its growing is a `load`
  event (a ResizeObserver), which the chat's pin to its end follows. Its rows show only the panes in its state `agents` (its Claude

  account's, each agent pane's via `account.OfPane`, cached and re-checked every 60s by `account.PaneCache`). Any route to
  its `hl:<name>` (`#/pane/<id>`: notification clicks, stale links) is replaced by its Desk. herdr's
  `pane.agent_detected` (fires on detect *and* release) is rebuild-triggering, so agent presence and
  `launchCwd` stay current across exit/`cd`/relaunch in one shell. Its behavior lives in the bundled `orchestrator/rules.md`
  (and the user's local.md), not in code.
- **Headless orchestrators** (built through S5; the pilot and the switch, S6, in `.omc/plans/headless-orchestrator/`): every entry
  runs as the bridge's own child, `claude -p` over stream-json (the TUI mode, an agent in a herdr pane, is gone). `headless.go` (its process in `headless_child.go`, the user's messages and the outbox in `headless_outbox.go`, its
  questions in `headless_questions.go`, its workers' wake-ups in `headless_wakeups.go`, each part's rules pure beside it:
  `outboxStep`, `outboxEnd`, `asking`, `undeferred`, `wakeHold`, `watchStep`): one `headlessRunner` per
  such entry (start with the billing checks and the orphan scan; send, also mid-turn; interrupt as a
  `control_request`, no answer in 2 s → kill + `--resume`; it answers with the user's last message, `restore`, once, when no turn has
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
  `[yoicks] compaction failed: <why>` at a failed one's output, a system `local_command` line, `compactFailure`),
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
  bridge), and `todo`, its Desk's to-do list for the user
  (`internal/todo`: one list per orchestrator in its Desk's `state/todos.json`, kept across Stop, Clear and restarts; an item
  `{id, text, agent, url (http(s) only), due, createdAt, note, source}` (`note`: why it is there, a line or two, `add`'s
  and `edit`'s; `source`: the tool_use id of the call that added it, its `_meta`'s, `todo.Change.Source`), sent as state `orchestrators[].todos`; the user ticks one off with
  `DELETE /api/orchestrators/:name/todos/:id`, which wakes a running Desk with `[yoicks] to-do done by the user: <text> (<agent>,
  <url>)`, or dismisses it (`?dismiss=1`: undone, not needed; `[yoicks] to-do dismissed by the user: …`, after which rules.md has it
  take no next step, take no PR's dismissal for its merge, and not add the item again unless asked), or snoozes it (`PATCH {due}`: a later due, its reminder re-armed; no
  wake-up, as there is nothing for it to do, and the list it reads shows the due) (`tickedOff`: coalesced as a worker's wake-ups; a stopped Desk is never told, its next start neither: the user knows, and
  the list shows it), unlike the orchestrator's own done; an item come due is checked first, once per due, from the bridge's
  minute tick (`TakeDue` marks it `checking` until `todo.CheckWait`, 5 min, in todos.json; todos.go's `checkDue`): a
  github.com PR's is looked up as `todo-status` does (`s.prStates`, gh), merged or closed taken off unreminded and the Desk
  told (`[yoicks] to-do taken off, its PR was merged|closed unmerged: …`); the rest wake a running Desk with `[yoicks]
  to-do due: <text> (id <id>, <agent>, <url>)`, whose `todo` `edit` (`{id, text?, due?}`: the id alone confirms it, a
  later due puts it off, unreminded) has the user reminded of it as it then reads, and whose done of it reminds of
  nothing; a check that runs out has the user reminded of it as it is, never twice, and a Desk that can't be woken
  (stopped, `takesWakes`) checks nothing: its items are reminded as they are at once (`Remind`), none taken off
  unseen. The reminders go in one `orchestrator_alert` of kind `todo` per Desk and call (the phone tags
  notifications by Desk), ntfy and `notification.show` (`todoAlert`, the store's `onRemind`); blocked workers and the Desk's question are not
  items: the web shows those from the State (a schedule from the To-do watch template looks at the lists' PRs,
  `yoicks todo-status`); `approve` is the child's
  `--permission-prompt-tool`: AskUserQuestion becomes state `headless.pending` (answered by
  `POST …/answer`: several questions show one at a time, a step each above them (`#headless-prompt-steps`, a radio group: its header, on two lines at most and then cut short, the one on show in full in the line above, ✓ once it has an answer, none past the first without one) and Back/Next under the options, each keeping what it was given until the last one is answered, so an earlier one can be changed; the panel's "Type something." is a question's own answer (Enter on a PC: its Next/Send, as the composer's), its "Chat about this" opens a field of its own under it (Enter on a PC: its Send; Escape, or the option again, closes either field), whose `/send` names it (`question`): written, then the question refused with Claude Code's words; the composer is locked while a question is open, its draft, quote and images as they are (nothing but a sent message empties it: a Reply or an Ask is a quote beside the draft, and what was written about a question that went unsent goes after it, `addToDraft`); `/send` without it while a question is open or on its way is a 409 `question_pending`, unwritten; `…/answer {chat}` refuses it alone), held open with progress, anything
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
- `herdr-plugin.toml` — actions/panes call `./bin/yoicks`. `[[startup]]` runs the start action's `./bin/yoicks start`
  at each herdr server start (herdr 0.9.5's `run_plugin_startup_hooks`: once the session is restored and the socket is
  up, again at a live handoff, never at a client attach, config reload, link or enable; async, cwd the plugin root, the
  action's env with `HERDR_PLUGIN_EVENT=startup`, output in `herdr plugin log list`; the server re-reads a linked
  manifest when it starts), so a reboot needs no start by hand: `start` does nothing while a bridge runs, and nothing at
  all under the hook with config.json's `"autostart": false` (internal/cli's start's only read of it). `[[build]]` (`scripts/plugin-build.sh release`) runs on
  `herdr plugin install`/`update` only — never for a linked plugin (not on link, relink, update,
  enable or a herdr restart; checked on 0.9.5): it downloads the GitHub release binary of the
  manifest's `version` and checks it against the committed `release/checksums.txt` (no line or a
  mismatch fails; never a fallback to a source build). Without `release`, as run by hand in a
  linked checkout, `plugin-build.sh` builds that checkout from source (so the linked main is
  always main's latest, whatever release exists), with pnpm at `packageManager`'s version (`pnpm-workspace.yaml`: the
  workspace, and `minimumReleaseAge`, the 7-day cooldown), or without pnpm through `npx`, so Node.js alone builds it. `scripts/release.sh <version>` builds the 4 release binaries
  (linux/darwin × amd64/arm64, pinned toolchain, stripped, `-X …/internal/app.Version`) and writes the
  checksums + manifest version; the docs' Development page (`site/docs/en/development.md`, Releasing) has the rest
- `site/` — the public site, https://yoicks.y011d4.com/, which `.github/workflows/pages.yml` deploys from main
  (PRs only build it, in ci.yml's `docs` job). `pnpm run build` there makes all of it in `site/dist`: the landing at
  `/` (`static/index.html`, hand-written, both languages in one page: `?lang=en|ja`, else the last choice, else the
  browser's), the docs (`docs/`, VitePress, base `/docs/`: `en/` and `ja/` with the same pages, which the config
  checks; the language menu, hreflang and `sitemap.xml` pair them), `static/` copied as is (`screens/`: the landing's screenshots, which `sh site/screens.sh` makes from
  `tools/shots-fixture/`'s made-up data with the PR screenshots' own tool and ImageMagick, committed; `/vrt/`: the PR
  screenshots' viewer, below; later `/demo/`), then `check-links.mjs` (every link, image and anchor inside the site). Its own package of the
  pnpm workspace (`site/package.json`, VitePress 2 alpha pinned exactly; installed alone, `--filter herdr-yoicks-docs`):
  the app's dependencies, its build (`--filter herdr-yoicks`) and the binary never see it (`go:embed` takes `web/dist*` only)

The REST/WS/State JSON contract is documented in the docs' API page (`site/docs/en/reference/api.md`, and `ja/`). The Go bridge
and the TypeScript web share only this contract — change both sides together
(`internal/app/contract_test.go` writes `testdata/contract/` and
`web/test/contract.gen.ts`; `pnpm run check:contract` type-checks it against the web's types).

## Build / test / deploy loop

```bash
pnpm install --frozen-lockfile --filter herdr-yoicks && pnpm run build:web   # tsc type checks (web, sw), then vite build → web/dist (embedded)
pnpm test                     # web tests (Vitest; Node per package.json engines, pnpm per its packageManager)
pnpm test --coverage          # the same, with every web/src file's coverage (web/coverage/)
pnpm run check:tests          # the web tests type-checked (tsconfig.test.json; Vitest strips their types unchecked)
go test ./...                 # bridge + CLI (CI: go test -race ./...); no web build needed
go build -o bin/yoicks ./cmd/yoicks   # after build:web: without it, the bridge refuses to start
S=$(mktemp -d) && HERDR_PLUGIN_STATE_DIR=$S XDG_DATA_HOME=$S HERDR_YOICKS_PORT=8392 ./bin/yoicks run   # dev run (its own Desks)
pnpm install --filter herdr-yoicks-docs && pnpm --dir site run build   # the Pages site → site/dist (links checked); pnpm --dir site run dev: the docs, hot reload
```

The web UI from source (Vite on :5174, hot reload, no service worker: it registers only in a
build; React's StrictMode runs each effect twice there, so an opened pane reads twice), against a
dev bridge:

```bash
STATE=$(mktemp -d)   # the bridge's state (token, bridge.log) and data (the Desks' dirs)
HERDR_PLUGIN_STATE_DIR=$STATE XDG_DATA_HOME=$STATE HERDR_YOICKS_PORT=8392 ./bin/yoicks start   # stop: the same, with stop
echo "http://localhost:5174/?token=$(cat "$STATE/token")"   # the URL to open (this throwaway bridge's token only)
YOICKS_DEV_BRIDGE=http://127.0.0.1:8392 pnpm run dev         # /api and /ws proxied to that bridge
```

To check the built app, SW included, without rebuilding the binary: `pnpm exec vite build --watch`
and run the bridge with `YOICKS_WEB_DIR=web/dist`.

Deploying to the running bridge (the binary of the checkout herdr links, normally main's), in
that checkout, with the PC at hand. The gate is CI, not a local e2e run: each push to main runs
all of ci.yml, e2e's Tier 1 included, so the run of main's head checks the merged PRs together,
and `redeploy.sh main` deploys only a commit whose run passed:

```bash
sh scripts/redeploy.sh main      # fetch, CI's run of origin/main, build, wait for the Desks, stop, fast-forward, start, /healthz
sh scripts/redeploy.sh <commit>  # rolling back: the same, to <commit> (detached), without CI
```

Before stopping anything, `main` waits for CI's run of the very commit it deploys (`gh run watch`)
instead of deploying past it: the run takes about 3 minutes, and a bad deploy is a restart the phone
feels and a rollback by hand. No run yet, a failed one, or a cancelled one (main moved on, so CI
dropped it) refuses: run it again later. Then it builds, the bridge running on: the commit's own
`plugin-build.sh source` (any commit's, a rollback's too) in a worktree of its own inside the lock
(`.git/yoicks-redeploy.lock/build`), so neither the checkout nor `bin/yoicks`, which the stop action
runs, changes before the stop (after it: the switch, then the worktree's binary and `web/dist` moved
in); a failed build stops nothing. Last, with nothing between that and the stop, it waits until no Desk is working, at a question,
compacting or has a wake-up queued (state `headless.queued`: wake-ups go `wakeCoalesce`, 3 s, after
they come, so none queued means none starts before the stop; one that comes after the look is
saved and goes after the restart, and one coming due once the shutdown began waits for it too), free
on two looks in a row (a message written mid-turn starts its turn as that one ends, reading done
meanwhile). After 5 minutes (`REDEPLOY_IDLE_WAIT`) it gives up, stopping nothing; `--force` doesn't
wait (an emergency, the user's call: the allowed command is the plain one). So a deployer needs no
check of its own: run it and report the `BUILD` and `CACHE` it prints, or the Desks it gave up on.

It also refuses (before stopping anything) outside the linked checkout, while another one runs
(`.git/yoicks-redeploy.lock`, its pid inside; one whose pid is gone is taken over), on a dirty tree,
when local main can't fast-forward, and when `herdr-plugin.toml` would change: herdr caches the
linked manifest, so that switch is by hand (it prints the steps: stop, switch, build, `herdr plugin
link`, start). Any failure after the stop puts the old binary back and starts it. It prints the `BUILD`
and `CACHE` that Settings → App version should show on the phone. A commit from before the script
(before the Vite build) has no copy: `t=$(mktemp) && git show main:scripts/redeploy.sh > "$t" && sh
"$t" main`. `.claude/settings.json` allows exactly `sh scripts/redeploy.sh main` (auto mode too, once
the folder is trusted); a rollback still asks, since a wildcard would let any commit, an unmerged
one included, reach production. A Desk needs nothing: the restart resumes
it, and a resumed session reads the CLAUDE.md and rules.md of its start (checked live on Claude Code 2.1.322).

**Service worker cache**: the build generates `CACHE_VERSION` (`herdr-yoicks-` + 8 hex of a hash
over every built file's name and content) and the SW's asset list: never bump or edit them by
hand. Any change to a served file renames the cache, so phones pick the new build up; Settings →
App version shows `<version> (<BUILD = the JS hash>) cache <8 hex>` (the version: the State's, the bridge's
`Version`, `dev` for a source build). Headless-browser checks keep
a registered SW across runs — always use a fresh `--user-data-dir` profile.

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
- **herdr's waits** (S0 row 15, 0.9.5): `agent.prompt { target, text, wait: { until } }` is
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
  server log, 2026-11-29: two workers started at once). herdr calls a launched agent ready 3 s
  after `agent.start` once its screen looks idle; `agent.prompt` (bracketed-paste text, then Enter
  300 ms on) then landed 6–11 s before Claude Code's SessionStart: the text stayed in its input
  box, the Enter was dropped, and herdr answered `agent_prompt_stalled`. Only that stall tells,
  so "delivered" waits it out (`deliveryWindow`, 7 s; worker's `deliverTask`: `wait.timeout_ms` 8 s, over
  the 5 s gate, so `timeout` means working) and a stall gets Enter again (`worker.TakeUp`:
  `agent.send_keys ["enter"]`, only at idle/done, never at a dialog; given up, Ctrl+U clears the
  box). `agent_not_running` only comes after the submission: the agent ended on it (`/exit`, a
  crash, its pane closed): delivered, nothing to follow (`worker.ErrEnded`; past the window, a wake-up).
  Each start's and delivery's MCP call is kept past the 60 s with progress, as approve's is.
- **Only an ANSI read tells Claude Code's greyed prompt suggestion from typed text** (0.9.5, Claude Code 2.1.322,
  2026-11-30): its input line, right under the box's `─` rule, reads `❯`, an NBSP, then `ESC[0m ESC[2m<suggestion>ESC[0m`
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
  (`applyCompletionSeqs` → `completionSeq`, plus `state_change_seq` → `stateChangeSeq`, a
  server-wide counter that orders status changes; verified live on 0.9.5). Not `sinceUnixMs`:
  that resets on a bridge restart.
  Don't fake it with `pane.report_agent`: that hijacks the agent's hook lifecycle authority.
- Invalid enum values in request params make herdr **drop the connection
  without a response** (surfaces as opaque "connection closed"). The bridge
  validates enums in REST routes and returns a clear 400 instead.
- `recent` reads cap at 1000 lines regardless of the requested count.
- **AskUserQuestion's dialog** (Claude Code 2.1.332 on haiku, 2026-12-02: a throwaway tmux session, then answers
  through a bridge on a private herdr; what internal/question/keys.go reads): the tool_use (every question, option,
  description, preview, multiSelect) is in the transcript before the dialog draws, though herdr may call the pane
  blocked a moment before the line is written; its tool_result once answered (`toolUseResult.answers` by question
  text, `annotations` {preview, notes}) or refused (Chat about this: is_error, "The user wants to clarify these
  questions…"). Drawn: a rule, `←  ☐ Base  ☒ Sections  ✔ Submit  →` (☒ answered; one single-select question has
  ` ☐ Base`, no tabs and no review: its answer submits it), the question (a long one's lines each start `│ `), the
  numbered options with their descriptions under them (at the label's column), `N. Type something.` (typed text in its
  place; the placeholder grey as the row's number, dim while focused, typed text plain: only an ANSI read tells text
  with its words from it, `placeholder*.ansi`), multiSelect's
  `[ ]`/`[✔]` boxes and its `Next` row (`Submit` on the last question), a rule, `N. Chat about this`, the hint. A
  digit picks and moves on, but Type something's only moves the focus there, to type; on a multiSelect a digit ticks
  or unticks, the focus staying (an empty Type something too; one holding text wasn't tried). ↑/↓ move the focus
  (out of Type something too), ←/→ and Tab the tab, but in Type something ←/→ and digits are its text's; that row
  takes text typed or bracketed-pasted (on a multiSelect that ticks it; 900 characters are drawn whole, wrapped),
  then Enter. With previews: no Type something, the preview's box right of the options, `Notes: press n to add
  notes` under it (n: `Add notes on this design…`; text, then Enter picks the focused option with its notes), Chat
  about this unnumbered (focused, the option keeps its ❯ too). The Submit tab: `Review your answers`, ` ● <question>`
  and `→ <answer>` each (a long question, as a worker's often are, after a `│` on each of its lines, ` │ ● <question>`
  then ` │   …`, as on its tab: `review-long.txt`; no notes; a single-select's text as typed; a multiSelect's picks in the options' order, then
  the text, `, `-joined, an item holding a comma quoted, its quotes escaped: `bug, "see \"docs\", later"`; `⚠ Some
  questions are unanswered`), `1. Submit answers`, `2. Cancel`. A permission prompt's tool_use is in the transcript
  before its dialog too; its **No** (a digit) ends the turn ("Interrupted · What should Claude do instead?"), herdr
  then calling it idle or done; Tab on it opens "No, and tell Claude what to do differently".
- **A permission dialog's screen moves above its box** (Claude Code 2.1.332 on haiku, 2026-12-03, a private herdr):
  the `●` of a running tool blinks (`● Calling …` of an MCP call, `● Fetch(…` of a subagent's), about every 0.7 s,
  while the dialog waits; a Bash or Edit waiting on its dialog doesn't. So a prompt's identity is its box's alone
  (`question.PromptIdentity` from the top rule `ParsePrompt` finds), or a read a second old 409s. The box holds the
  whole command, wrapped (each line after `│ `), so its top rule can be far above the options (14 lines for a
  five-line command).
  Shapes in `testdata/ask-dialog/permission*.txt`, made-up content.
- **`visible` is the desktop's viewport, not the live screen** (herdr 0.9.5 source + live): scrolled
  up in herdr (`pane.get` `scroll.offset_from_bottom > 0`), it keeps returning that old text while a
  prompt waits at the bottom — the phone then found no menu at all. `recent` (and `detection`,
  text only) stay at the bottom, so every screen read (internal/herdr's `ScreenRead`) is `detection`
  for text and `recent` with `lines = viewport_rows` for ANSI, scrolled or not: a branch on the
  scroll state would race a scroll between `pane.get` and the read. Never a `recent` *text* read
  of the screen: asking more rows than an idle alt-screen agent's screen has (it can shrink after
  `pane.get`) makes herdr scroll the app to capture history; ANSI reads never do.
- **A workspace's `worktree` object is only sometimes present.** herdr attaches
  `worktree = { repo_key, repo_name, repo_root, checkout_path, is_linked_worktree }`
  to workspaces it opened via its worktree flow — including linked worktrees — but
  plain checkouts often arrive with no `worktree` field, and it **never carries the
  branch** (verified live: `worktree` has repo_key/paths/is_linked_worktree only). So
  `internal/gitx/worktree.go` resolves git with `git rev-parse` to fill in the branch.
  For a herdr-tagged worktree it resolves the **stable `checkout_path`** (not the pane's
  mutable `foreground_cwd`, which an agent `cd` can move) and layers only the branch onto
  herdr's authoritative identity — so a wandering pane can't repoint or clear the repo; an
  untagged checkout has no herdr identity, so it derives its full worktree info from the
  pane cwd (and clears when that stops resolving). `repo_key` uses git's
  shared `--git-common-dir`, matching herdr's own repoKey. In the UI each card (and agent
  row) shows the agent's herdr name (`herdrName`, else its tab name), under it its purpose
  (state `purposes`, when given: two lines at most, all of it on hover), then one dim line,
  its location and git branch (each in full on hover, the location with its launch dir's whole path; a phone has neither), its kind (a Claude pane's model in its place once it has replied: state `models`, its transcript's last reply's, `transcript.LastModel`, found by the session herdr's snapshot and `agent.list` give, `AgentInfo.session`, so no herdr call, through a `account.PaneCache` of its own; a Codex pane's from the start, `account.PaneCodexModel`: its process's `-m`/`--model`, else its Codex home's `config.toml` `model`, none with a profile or `-c model=…`, as Codex 0.172's TUI runs its session in the shared app-server daemon, which runs herdr's session hook without the pane's env, so herdr ties the pane to no session and so to no rollout); the drawer title is the name, the model and the location, the purpose a small
  line under them. Rows of one status are most recent status change first, each naming its own location (`cardLocation`).
  The order is herdr's `stateChangeSeq` (a change
  not fetched yet counts as newest), then `sinceUnixMs`: that one lives only in bridge memory,
  so a bridge restart resets every row to "just now" — ordering by it alone sank agents
  working since before the restart. A cwd git can't resolve just renders plain (graceful degradation).

## The two scrolling mechanisms (phone pane view)

1. **Panes with terminal scrollback** — the view is one continuous buffer:
   `#term-history` (recent-source prefix, refreshed ≤ every 10s) above
   `#term-live` (current screen, WS-pushed). Scrolling is local and smooth.
2. **Zero-scrollback panes** (full-screen apps; e.g. Claude Code with
   `"tui": "fullscreen"`) — nothing exists to scroll locally. Swipes are
   forwarded as SGR wheel events through `POST /api/panes/:id/scroll`
   (batched steps, fling momentum); the app scrolls its own view and the
   updated screen comes back via watch pushes. Heuristic: empty history
   prefix + pane has an agent (`appScrollPane`). Arrow keys are NOT a
   substitute — they trigger composer history in Claude Code.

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
- Reads are confined to `~/.claude/projects` (sessionId regex + path containment);
  the client only sends a paneId — sessionId/cwd come from herdr. The `session`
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
  2.1.322's classifier, seen in a real session 11-27). `NormalizeLine` makes it an assistant
  item (`narration`), so the Desk shows it; as thinking it was hidden.
- The tailer reads new bytes from a byte cursor that always sits on a newline
  boundary (safe for multi-byte UTF-8); a trailing partial line is left for the
  next read. WS `watch_transcript` re-resolves the session id each tick so a
  mid-session reset (`/clear` → new session file) triggers a `reset` rebuild.

## Touch/DOM rules in the web UI (regression-prone)

Per component and engine. innerHTML (and `dangerouslySetInnerHTML`) takes only escaped HTML:
`ansiToHtml`'s and `renderMarkdown`'s / `inlineMarkdown`'s output.

- **`terminal.ts`: never replace terminal DOM during an active touch** — the browser cancels
  the in-progress scroll gesture. Renders defer via `pendingAnsi` while
  `terminalTouchActive` or scrolled above the bottom, and flush on touchend /
  return-to-bottom.
- **Lists of agents have the same hazard** (a Desk's column, in the PC's sidebar or a phone's drawer of Desks, and the rail). State pushes
  (agent_status_changed etc.) arrive constantly, so the scroll container must stay the **same element**, with
  the rows keyed by pane id (a recreated one snaps `scrollTop` to 0 and cancels an in-progress drag), and opt out of
  scroll anchoring (`[overflow-anchor:none]`: Chrome's scrolls it after a row a push moved). Like the terminal, it
  holds still while a finger is down and shows the latest State on the macrotask after touchend (`useHeldState`,
  `setTimeout(0)`, so a still tap's click lands first). e2e's P18 checks it on the drawer's column. A blocked row's reads
  (`questions.ts`'s and `blocked-prompts.ts`'s, what it waits on) are held the same way: the rows draw them once the last finger lifts (`drawn`, `held`),
  as a part of the row replaced under the finger would lose the touch's end and turn a tap into a long press.
- **`pane-view.ts` / `terminal.ts`: one instance per opened pane.** Each opened pane gets its own
  `createPaneView` / `createTerminal`, and the shell destroys it on leaving (`app/routing.tsx`'s
  `handleRoute` → `closePaneView`): `destroy()` stops its timers and listeners, and
  every async continuation checks `destroyed`, so a stale response can't poison the next pane's
  view. Within a pane, reads also drop a response a newer read or WS push superseded. A drawer
  opened over a Desk suspends the Desk's view (no timers, messages or reads; resumed on close) and leaves its DOM: the pane ids (`#pane-view`,
  `#chat-log`, `#terminal-output`, `#screen-pane`…) then exist twice, so select inside `.agent-drawer`.
- **`chat/Composer.tsx`: the composer is uncontrolled.** The textarea (Mantine's Textarea, without `autosize`, which
  would fight the value the code sets: `autoGrow` sizes it) has no `value` prop, so a state
  push never resets what is being typed, an IME composition included. Enter sends only on a PC
  (Shift+Enter: a newline), never the Enter that confirms an IME conversion (`isComposing`, or
  keyCode 229), and once per held key (`composer-keys.ts`); on a touch device only Send sends.
- **`app/App.tsx`: `#topbar`, `#reconnect-banner` and `#screen` stay the same elements** for the
  app's life (e2e observes `#screen`); a route render swaps what is inside them only.
- **The page never scrolls, not even by script**: `body` is `position: relative; overflow: clip` (style.css). With
  `overflow: hidden` a `scrollIntoView` or a focus could still scroll it whenever something placed absolutely with no
  positioned ancestor sat past the window's bottom (an `sr-only` label far down a Desk's long column): bringing an item into
  view (a worker's thread opened at it, as there was) scrolled the whole shell up and left an empty strip under it.
- **A row a finger swipes or presses (`shared/RowTouch.tsx`'s `useRowTouch`: a to-do item's, an agent's, which goes left only)**: while the finger is down the row is moved by its
  style alone, never drawn anew (a node replaced under the finger loses its touchend, and the tap after it with it); what
  a gesture opens is laid over it (the long press's sheet) or comes at the lift (a swipe's Done), never at a threshold.
  Nothing waits for a click that may not come (no "swallow the next click" flag); a gesture's own touchend is cancelled
  instead. Its touchmoves, once a swipe's or a press's, are cancelled by a non-passive listener of its own (React's is
  passive): left to the browser, a fast swipe leaves a fling going and Chrome takes the next tap (one 300ms after the lift, not one 600ms after, over CDP) to stop it, so a
  Dismiss tapped right after the swipe that uncovered it did nothing (e2e's H9.swipe).
- `terminal.ts`: double-tap detection requires two *stationary* taps (movement > 10px within
  a touch disqualifies it) — fast swipe flicks must not trigger it.
- WS pushes are deduped server-side against the last serialized state;
  `sinceUnixMs` carries over across re-snapshots so rebuilds don't defeat it.
- **Wide screens (a PC)**: the PC layout is `web/style.css`'s last block, `@media (min-width:
  1024px)` (the `lg` breakpoint); none of it applies below 1024px (every phone, landscape too), so the phone layout stays
  as it is. It keeps the scroll containers full width and makes the readable column with their padding
  (`--wide-gutter`; the bars and the composer around the chat take it as a `lg:px-(--wide-gutter)` class).
  At that width (`WIDE_QUERY`, `theme.ts`; theme.test checks it against style.css and `lg`) the shell
  also draws the sidebar (`#sidebar`, `desk/Sidebar.tsx`, 368px by default) on every screen but the token one: the rail of Desks
  (`#desk-rail`, 68px: the app's mark; a square per orchestrator's Desk, `.sidebar-desk`, its first letter, its needs count
  and its dot on its corners, its name under it, a link that opens it; after the last `+`, Settings on the form for one
  more; at its bottom the connection dot, `#conn-dot`: App.tsx draws it there, else in the topbar (a phone's drawer has one without the id), shown only while the link is down (style.css hides `.connected`: green, it read as a Desk's status dot), and ⚙, `SettingsButton`:
  the rail's, `rail`, one `#btn-settings`: a phone's is in its drawer of Desks, the topbar has one only on the no-Desk screen), then the Desk on show's column (`#desk-panel`,
  `desk/DeskPanel.tsx`, `--desk-w`, 300px by default; its right edge is `shared/Resize.tsx`'s handle: a drag, ←/→ while focused, a double click its default again; the width this browser's, localStorage, set on the root as `--desk-pref` as the module loads, which style.css clamps against the window, the chat keeping its room: 220–560px, `--sidebar-w` registered by `@property` so it reads as a length; the Desk's name at the topbar's height, its needs, its agents with their counts,
  `StatusCounts`, then Other: the agents no Desk's account lists, of every status, blocked first, as `AgentRow`s,
  `deskGroups`; no Desk has them, and a phone has only their notifications). The Desk on show is `shown.hash`'s
  (App.tsx), so a drawer or Settings in front of a Desk leaves it marked and its column as it is (its rows have no Ask
  while an agent's drawer covers the Desk's composer). The topbar beside it is the
  screen's own. It comes first in `#app`, in a
  slot of its own, so `#topbar`/`#reconnect-banner`/`#screen` stay the same elements as it comes and
  goes; while it is there `#app` is a two-column grid (`#app:has(> #sidebar)`) and `--sidebar-w` is its
  width, for an overlay that should leave it usable (an agent's drawer, from Show here or a notification: the dimmed part
  starts at `--sidebar-w`, so the sidebar stays usable under it). It holds still while a finger is down
  (`useHeldState`). A click on an agent's name at this width (a blocked chip, a worker's name) opens
  it in herdr (`openAgent` → `focusInHerdr`), but a worker's in a running Desk's chat or on its to-do item filters the
  chat to its topic (`openWorker`); the chat takes the rest of the width; a click on a row opens its menu, Open in herdr, then Show here, the drawer, and Stop agent… (a Desk's rows: Ask the orchestrator too).

## Security invariants

- Every `/api` and `/ws` request requires the bearer token
  (`timingSafeEqual`); `/healthz` is the only open endpoint. `/crit/<id>/` (a crit review's page, internal/review) takes
  instead its cookie, which a one-time code from its token-authenticated `POST /api/crit` trades for (constant-time compare; 404 without it); crit's own
  port is loopback and never exposed.
- The tokenized connect URL is printed only by the `qr` entrypoint (the "Connect phone" pane): the
  user's one way to get it. **The token is never logged**: the bridge's startup line (the run pane,
  0600 bridge.log), errors and requests (a `?token=` query included) never carry it, since workers
  read the log; `start` also redacts it from lines an older bridge wrote. **Never print the token in
  action stdout** — herdr captures action output into its plugin logs. `TestGoLifecycleCommands`
  (record-wire) checks the actions' output, bridge.log and the run pane for it.
- Bind stays loopback-only by default; remote access is Tailscale's job
  (`tailscale serve`). No outbound requests unless `notify_url` is set, or a schedule's check command
  reaches out itself (the user's command, run as written), or the user reviews a PR in crit (gh asked its branches; with no checkout on
  its branch, `git fetch origin` of it and its base in that repository, no FETCH_HEAD, at its start, at comment changes
  and before each round and once a minute while its page is open, a fork's with `git ls-remote origin`; crit's update check and sharing are off), or a to-do item with a github.com PR link comes due (the user's gh
  asks GitHub that PR's state, as `todo-status` does), or a worktree removal is asked for (once no agent runs in it,
  `git fetch origin` in its repository and, for a branch not upstream, the user's gh asked whether a PR of it was
  merged; removed or not).
- A schedule's check command can be set from the app, as everything of a schedule: the token already types into any
  pane, so it adds no power. What is kept: nothing else of a schedule goes into the command line, 30 s then its group
  killed, its output bounded and marked as data for the Desk (rules.md says so), never logged (nor the command, nor the
  instruction: the log has ids; a failure's last stderr line reaches the State and its alert), 6 wake-ups an hour on
  their own, and each save told on the PC with the schedules that got a new command.
- Static file serving keeps the resolve+prefix path-traversal guard.
- The web UI edits files only through routes that name what they edit (an orchestrator's `local.md`; a Desk's desk.json
  and env.json, their `schedules`; config.json's `canary`, `public_url`, `launch_profiles` and `desk_order`), never a path, and only whole, through `fsx.SaveText` (above), and
  only regular files: a symlink in such a file's place is neither followed nor replaced. In config.json it can set no
  other key: not where the bridge listens (a mistake there leaves the phone outside), not `notify_url`. `public_url` is
  where the connect link sends the token: only an http(s) address, and its save is told on the PC with the address. A
  Desk's env is in its env.json (0600, in its 0700 dir, never config.json or desk.json), its other variables write-only from the app: `GET /api/config` has their names, a save sets one anew or
  takes one out (typed in a password field), and no answer, log line or notification ever carries a value; what a Start refuses (billing variables,
  a home of its own) can't be set there, and a Desk's env is still checked at each Start. **The token is the boundary**
  (the user's decision): whoever has it can already make a Desk or a worker run anything and type into any pane, so
  the app holds back nothing that would only matter once the token is out (a profile's program, `PATH`, a proxy);
  what it keeps is for mistakes (the masked values, the backups, the rev check, the restart that can't lock out).
  Every config save is told on the PC. It never reads or writes: the token, an `.mcp.json`, any login or credential
  file, Claude Code's settings (an account's, a repository's, an orchestrator's `settings.local.json`: `env` may hold
  secrets, `hooks` run commands), an `.envrc` (shell code, and `direnv allow` is the user's approval), or anything of the
  user's own setup outside the plugin. What a save wrote is never logged (`bridge.log` gets the file and its size).
- A headless orchestrator stays on the Claude subscription (fail closed): its child's env is an
  allowlist (HOME PATH USER LOGNAME SHELL LANG LC_* TZ TMPDIR, TERM=dumb, then the entry's env; never
  `HERDR_*`, which would make herdr's hooks report it as a pane, nor a billing variable), and its argv
  never has `--bare` or `--dangerously-skip-permissions`. An entry env with `ANTHROPIC_*`,
  `CLAUDE_CODE_USE_*` or `AWS_BEARER_TOKEN_BEDROCK` is refused, and so is one with `HOME` or
  `XDG_CONFIG_HOME` (the checks, the account and the chat read the bridge's home); before each start `claude auth status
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
- Starting agents goes through `launch_profiles`: `POST /api/agents` takes a profile *name* → its argv, never a
  caller-supplied command/argv. The profiles themselves can be edited from the app (`PATCH /api/config`): not a new
  privilege, as the bearer token already grants full pane input ≈ a shell (so does `cwd`, passed through).

## Testing

- Unit tests: `internal/model/*_test.go` (state normalization, event routing, immutability),
  `internal/app/*_test.go` (routes, HTTP/WS), `internal/httpapi`, `internal/notify` and `internal/cli`'s and the web's: beside their source
  (`web/src/**/*.test.ts`; app.css and tsconfig.web.json leave them out, tsconfig.test.json type-checks them:
  `pnpm run check:tests`, in CI); `web/test/` keeps the contract fixtures, the
  render helper and the PR screenshots viewer's test. The
  routing-table test (`internal/herdr/client_test.go`'s `TestSubscribedEventsAreRouted`) asserts every subscribed lifecycle event is either
  rebuild-triggering or applied — keep it in sync with `buildSubscriptions`.
- Against recordings (`testdata/README.md`): the herdr client replays `testdata/scenarios`, and
  the bridge + CLI are driven through `testdata/wire` (`tools/fakeherdr`, a fake herdr socket).
  Both were first recorded from the TypeScript bridge the Go one was ported from; `record-wire`
  re-records the wire ones from the current build (only for an intended change; review the diff).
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
  run beside the rest on bridges of their own. The TS-recorded client scenarios run the client on a
  FakeClock kept at the real time's pace (`runScenario`), which a scenario may jump over a long
  wait (`Client.Jump`: ack-timeout's 10 s). fakeclaude is built once per test binary (`fakeClaudeEnv`).
- **The real Claude** only in `headless_live_test.go` (`//go:build claudelive`; CI only vets it):
  `go test -tags claudelive -count=1 -run TestClaudeLive -v ./internal/app` runs `claude` itself
  through the runner (haiku via the test-only `extraArgs`, the personal account, throwaway dirs,
  fakeherdr), about six turns, and prints `PASS|FAIL <item> <detail>` for plan §8's items plus
  `mcp_failure` (the bearer revoked mid-session: Claude Code 2.1.322 says `MCP server "yoicks"
  rejected the Authorization header in its config …`); `CLAUDE_LIVE_OUT` gets `{version, ok,
  failed}`. It removes only its own `~/.claude/projects/<slug>/`. Run it when Claude Code changes
  (it uses the weekly quota), then raise `verifiedClaudeVersion`. `scripts/claude-canary.sh` (its
  test: `scripts/claude_canary_test.go`, fake `claude` and `go`) runs it from the linked checkout
  for a new version or after 24 h and writes `<state>/canary.json` (`{at, version, ok, failed}`);
  `install` writes the hourly user timer, which the user enables; config `"canary": false` stops it.
  The bridge reads the file at its start and each minute (`checkClaude`):
  state `claudeCheck`, a `canary` warning on the Desks while it failed, the version warning
  tells it, and a failed check alerts once (`orchestrator_alert` with no name, ntfy,
  `notification.show`).
- **The real crit** only in `crit_live_test.go` (`//go:build critlive`; CI only vets it): `go test -tags critlive
  -count=1 -run TestCritLive -v ./internal/review` runs the `crit` on PATH through `Reviews` on a throwaway repository
  with a bare origin of its own, two stacked PRs worked on in one worktree, a stub `gh` and a throwaway HOME (crit's
  `~/.crit`), the worker being the test inside the handover, and prints `PASS|FAIL <item> <detail>`: a review worktree
  moved to the worker's unpushed commit at its reply and the comments moved by crit's diff, kept so at the next round,
  origin's commit when ahead, the page bar's `heads` and its button on a push mid-round, the worktree gone at the end, a checkout's commit at its next round, each stacked PR its
  own diff. Run it when crit changes.
- The `mcp_call` warning doesn't read Claude Code's error text: the MCP middleware notes the
  `_meta["claudecode/toolUseId"]` of each `tools/call` (`served`), the stream model reports each yoicks
  tool's result, and an `is_error` one for an id never served failed before reaching the bridge.
  fakeclaude names its calls the same way (`mcpfail` fails one without calling).
- Live verification is expected before claiming completion: healthz, an
  `/api/state` sanity check, and (for input paths) a scratch-tab round trip
  (`herdr tab create` → POST input → read back → close the tab).
- Gesture work: verify with headless Chrome CDP touch emulation
  (`Input.dispatchTouchEvent`, mobile metrics, fresh profile). "The screen
  changed" is not proof by itself on a busy pane — assert on content moving
  to *older* lines and on the composer staying clean. What the page measures from the events' `timeStamp`s (terminal.ts's
  fling velocity) is fixed by passing each its time (`timestamp`; tools/e2e/cdp.ts's `drag(…, stamped)`): left to Chrome, they
  carry when it delivered them, 12-50ms apart for moves sent 8ms apart, hundreds under a CPU's load (P10.app-fling missed so).
- **e2e** (`tools/e2e/`, run as `node tools/e2e/main.ts`: the web UI's end-to-end checks, headless Chrome over CDP, no
  dependencies; the checks by area in `items/` (`app`, `pane`, `desk`, `settings`, `headless`, `tier2`), run in `main.ts`'s
  `ITEMS` order, each with the panes it `needs` set up first, `fixtures.ts`): CI runs Tier 1
  on every PR and every push to main, over a private herdr (the release binary of `HERDR_VERSION`,
  pinned by SHA-256 in ci.yml), in two parts on two runners (`e2e (part 1|2)`: the items before
  ci.yml's `E2E_SPLIT` and those from it on, `--until`/`--from`) under one check, `e2e`, green when
  both passed; main's run is the gate before a deploy (above).
  By hand it is optional, for debugging a UI flow or writing a check: the same, in a root of your own
  (its own lock: no other worker's run to wait for) and nowhere production shows:
  ```bash
  export E2E_ROOT=$(mktemp -d /tmp/e2e-XXXX)  # short: the private herdr's socket lives under it
  go build -o "$FC/claude" ./tools/fakeclaude   # FC: any dir; the H items' wc-h1 runs it
  node tools/e2e/main.ts herdr start            # a private headless herdr for this root
  node tools/e2e/main.ts preview start --bin bin/yoicks --port 8396 --fake-claude "$FC/claude"  # a port of your own
  node tools/e2e/main.ts check --base http://127.0.0.1:8396 --tier 1  # lock, setup, checks, teardown
  node tools/e2e/main.ts preview stop --port 8396 && node tools/e2e/main.ts herdr stop
  ```
  The private herdr (`herdr server` under `$E2E_ROOT/herdr` as its HOME and XDG dirs: none of the
  desktop herdr's config, so not its plugins, which would start a second yoicks) takes every herdr call
  of that root and its previews while `$E2E_ROOT/herdr` exists; stopped, they fail rather than reach the
  desktop's. A preview and a run stay on the herdr they began on: `herdr start|stop` refuse while the root
  has a preview or an unfinished run, a run refuses a preview of the other herdr, and the default root
  (every worker's) gets none. Without `herdr start` (Tier 2, which needs the desktop's HOME and direnv),
  the preview is a throwaway bridge over the real herdr.
  Each check prints `PASS|FAIL <id> <measured> <condition>`; the exit code is the failure count.
  `--only P10,P12` picks checks, `--from ID`/`--until ID` the ones from an item on/before it; `--profile DIR` reuses a Chrome profile, for the old-SW round trip
  (`P2.old` → `P2.upgrade` → `P2.downgrade`, the old build served with `preview start --web-dir`).
  The file's header lists the rest (`setup --gonogo`, `block`, `teardown`).
  - Tier 1 is deterministic, shell panes only: `wc-shell` (`seq`) and `wc-less` (`less --mouse`,
    `report-agent`ed as claude, so it takes the app-scroll path). The checks start from and come back to
    `BASE`, `wc-o2`'s stopped Desk, and reach an agent as a phone does: its row in that Desk's drawer of
    Desks (`pg.goto` closes one a check left open), or `#/pane/<id>` (a notification). On the private herdr `wc-o1`/`wc-o2` get its panes'
    account (their HOME is its dir; `herdr start` drops `CLAUDE_CONFIG_DIR`), so those Desks list the run's agents; a reported agent needs a
    process in its foreground (`wc-probe` runs `cat`), or its account is unknown and no Desk lists it. `wc-o1`/`wc-o2` never
    start. Tier 2 (`--tier 2`) drives a real Claude (`wc-claude`, and `wc-h2` below) and refuses to run until
    `$E2E_ROOT/.envrc` sets the account's `CLAUDE_CONFIG_DIR` (`direnv allow`ed). `preview start`
    then gives the Desks that account as `env` (start the preview after the `.envrc`), and
    a Claude it starts in another account stops the run (`ENV: … account mismatch`). The default
    account is `unset CLAUDE_CONFIG_DIR`, not `~/.claude`: set, Claude Code reads a stale
    `~/.claude/.claude.json` instead of `~/.claude.json`.
  - `S3` saves from the app into the preview's config.json (Settings' General: the switch for the periodic check, the public URL and one more
    launch profile) and `wc-o2`'s desk.json and env.json (its Desks: its label and one more env variable) and checks the
    files: the key as the script greps it, the other keys and their order as they were, and that the variable's value is
    nowhere on the page once saved. It puts the files back.
  - `S4` is one more Desk from a phone: `+` after the Desks on its drawer's rail opens Settings on the form for it (nothing is saved), and
    `wc-o2`'s Desk, which never runs, says what a Desk is.
  - `S5` adds a schedule to `wc-o2` from Settings' Desks → Schedules (Run now off: it never runs), turns it off with its switch and
    deletes it, checking its desk.json at each step; it puts the file back.
  - `S2` edits the preview's `wc-o2` desk.json (its label), has Settings restart the bridge and checks it came back
    as the same pid on the new config, then puts the file back with one more restart: after H7, as both restart the preview.
  - The headless Desk: Tier 1's H1–H13 drive `wc-h1` on the fake claude (`--fake-claude`, needed for
    them); Tier 2's H-T2 the real `wc-h2`, which a preview *without* `--fake-claude` (and with the
    `.envrc`) has, answering on haiku (its dir's `settings.local.json`; H-T2 stops if the transcript
    says another model). Both with `YOICKS_HEADLESS_NO_TOOLS=1`; a run stops the ones it started.
  - Safety: over the real herdr (no `herdr start`), the preview controls it, and production (so the
    phone, notifications included) sees the scratch agents: say so before such a run. It mutates only what the run created
    and recorded whose live tab or workspace label starts with `wc-` (one guard, which the page's
    own API requests pass too), and refuses port 8390. Runs and `preview start`/`stop` take turns
    on `$E2E_ROOT/lock`, held by a separate `flock` process the bridge and Chrome never inherit.
    Teardown also runs on Ctrl+C; what it can't close stays recorded, and the next run retries it.
    `E2E_ROOT` defaults to `~/.local/state/herdr-yoicks-e2e`.
  - A new check first passes on the current UI (the main before a screen's port), so it isn't
    written to fit the new code.
- **PR screenshots** (`.github/workflows/screenshots.yml`): on a PR touching the web UI, CI shoots main's
  web build and the PR's (`node tools/e2e/main.ts shots`) and pushes the changed shots' before, after and where they
  differ (the after dimmed, the changed pixels magenta; Chrome decodes and compares the PNGs) to `refs/screenshots/pr-<n>`,
  outside the branches. One comment it updates says how many shots changed and how many didn't and names the changed
  ones (with their pixel count), each linked to the viewer, plus one link stepping through them all; it embeds no image.
  The viewer, https://yoicks.y011d4.com/vrt/ (`site/static/vrt/index.html`, one static page: slider, blink,
  diff, side by side; everything from its URL, `?sha=<that ref's commit>&s=<the changed shots>&pr=<n>#<a shot>`, the
  PNGs from raw.githubusercontent.com by commit, a CSP that allows nothing else).
  No herdr, no bridge: a stand-in serves `tools/shots-fixture/` (made-up data, typed as the web's
  `State`, so `pnpm run check:contract` fails when it goes stale; the shots are public, so never real
  data in it: `desks.ts` the State, config and rules, `agents.ts`, `todos.ts`, `questions.ts`, `chat.ts`, `activity.ts`,
  `scenes.ts`). Two kinds of shot. Four full screens, `screen-*` (`scenes.ts`: a running Desk on a phone and a PC, a pane
  over a Desk and Settings on a PC): how the components sit together, shown on the PR but outside the approval (a scene
  `extra`, the landing's drawer, is shot only when `--only` names it: `site/screens.sh`).
  And each component drawn alone (`web/src/shots/`, the comment lists them first: each feature's list, `chat.tsx`,
  `todos.tsx`…, joined in `index.tsx`, what more than one uses in `kit.tsx`): only a `vite build --mode shots`
  has it (main.tsx's branch, dead code in any other build; app.css leaves the dir out of Tailwind's sources, so the CSS
  is the same), at `#/shot/<name>`: that component on the fixture's State (or one made from it), in a box of a fixed
  width at the page's top left (a phone's viewport, or its place on a PC: `pc`), after its `act` (a tap that opens its
  menu…), shot as its box (or its `clip`) with any dropdown it opened, on the least of the State that shows it (a to-do item's menu, swipe or
  long press: a list of that one item, `todo-list` the whole list; `rail` the rail alone; `desk-drawer` the drawer over an
  empty Desk), so a change to one thing changes the few shots that show it. No topbar, rail or screen around it: a change to
  the layout changes the `screen-*` shots alone, a change to a component that component's. A new component is an entry in
  its feature's list (its sizes: a phone's alone unless it differs on a PC, `narrow-phone` for 320px), a new kind of screen a
  line in `scenes`. `node tools/e2e/main.ts shots --serve DIR` serves a build over the fixture to look by hand (`#/shot`
  lists them). A build from before shots/index.tsx (main's, the once) gets a 1x1 PNG for each component. CJK text is drawn from one font on every machine: a runner has none (a fixture's Japanese was shot as boxes) and a desk whichever it has, so the tool's Chrome, the checks' too, gets a fontconfig file of its own (`fontsConf` in tools/e2e/fonts.ts: the machine's fonts as they are, plus Noto Sans JP's variable font fetched once into `~/.cache/herdr-yoicks-e2e` by a pinned commit and SHA-256, `CJK_FONT`, and no other font that has kana, Han characters or CJK punctuation; Linux only), and the shots stop with `no font draws …` rather than shoot the CJK text a page shows as boxes (`cjkDrawn`, on each page before its shots; H13.long asks it of its headers); where the font can't be fetched, the machine's fonts are used as they are, with a line saying so. The same build shoots the same bytes: a browser
  context per shot, a frozen clock, UTC, no animations (CSS transitions off; not reduced motion, which made a
  popover's raster flip between runs), glyphs at whole pixels (`--disable-font-subpixel-positioning`: at 2x the check
  editor's monospace text, in a scroller of its own, now and then came out half a pixel lower), images decoded, one origin (a fixed port, 8397) for both builds and every run, the entry script
  under a fixed name (the app shows its hash). screenshots.yml only shoots (the PR's code, no token that can write)
  and uploads the shots; `screenshots-publish.yml` (`workflow_run` after each of its runs, and `issue_comment` when
  the bot's comment is edited: main's copy both, never the PR's, so a PR changes it only once merged; it checks out
  nothing) compares, publishes and sets the PR head's **`screenshots` commit status, the gate** (a required check):
  `pending` while a component shot's bytes differ from main's (the screens never gate) and the user hasn't approved exactly those pixels by **ticking
  "Approve these N visual changes" in the bot's comment** (a tick counts only from a sender the API says may write,
  on the bot's comment, and only when the digest that comment shows, its first line's `shown=`, is that of the head's
  component shots now, recomputed from its latest Screenshots run's artifact: the box as the comment has it now is the
  approval; a tick on an outdated comment approves nothing, unticking takes it back, a push whose shots differ
  brings the box back unticked; a run that finds the comment edited since it read it writes nothing),
  `success` when nothing changed or the user approved it, `failure` only when something is broken (the shots didn't
  render, a component not ready on the PR's side), `error` when the publish job fails; it links to the viewer on the
  changed shots. Pending blocks the merge without a failed
  run, so without a failure notification. No threshold, no masks: both sides render on one machine, in one Chrome.
  A change to `screenshots-publish.yml` runs only after it merges (no PR runs it first): check one by running its
  scripts locally with a stub `gh` on made-up manifests. By hand, for a
  quick look before pushing:
  ```bash
  git worktree add "$T/before" main && (cd "$T/before" && pnpm install --frozen-lockfile --ignore-scripts --filter herdr-yoicks && pnpm exec vite build --mode shots)
  pnpm exec vite build --mode shots --outDir "$T/after" && node tools/e2e/main.ts shots --before "$T/before/web/dist" --after "$T/after" --out "$T/shots"
  ```

## Conventions

- Lowercase conventional commits, no emojis, no AI co-author lines.
- **Only the user ticks or unticks the approval box in the bot's screenshots comment** (it approves a PR's changed
  component shots: PR screenshots, above). A worker never does, by any means (an edit of the comment through `gh` or the API):
  workers share the user's GitHub account, so GitHub can't tell them apart, and this rule is the only thing keeping
  the approval the user's. Likewise a worker never sets the `screenshots` status (main requires it from GitHub
  Actions, so the user's token can't, but a workflow a PR adds could). A pending or failing `screenshots` status over
  intended changes is reported to the user, not worked around (no edit to the fixture, a scene or the workflows to
  make it pass).
- **Neutral names only** (this repo is public): fixtures, tests, docs, commits, PR text and comments never carry the
  user's work names (Desks, organisations, repositories), even ones seen in production data or a herdr pane; use
  `personal`, `work`, `side`, `o/r`. A local git hook may refuse a commit or a push: report it to the user, never
  bypass it (`--no-verify`).
- Docs: the user-facing docs are `site/docs/en/` and `site/docs/ja/`, the same pages in both languages (a page in
  one only fails the build); a behavior change updates the page in both, in the same PR. The READMEs are short (the pitch,
  install, the docs' page list): a new docs page goes into both of their tables.
- TS sources use explicit `.ts` relative-import extensions (`node` runs `tools/vectors/*.ts`
  on them directly; Vite bundles them). No raw control bytes in
  source — write ESC as the literal six characters `\u001b` in string escapes.
- Dependencies: the binary's are `github.com/coder/websocket` and, the one exception made,
  `github.com/modelcontextprotocol/go-sdk` (v1.8.0: the stripped binary +2 MB, 8 indirect modules; S0 measured
  them) for the headless orchestrator's MCP server: Claude Code's MCP client changes (`server/discover`,
  protocol versions), and the official SDK follows it where a hand-written server would have to. Don't
  add more without a strong reason (QR uses the system `qrencode`, falling back to a plain URL). Node, pnpm and the npm
  dependencies are development-only: React and Mantine are bundled into the web UI; the rest
  (TypeScript, Vite, Tailwind, Vitest, happy-dom) is for its build and tests.
- herdr's API schema (`herdr api schema --json`, protocol 22 = herdr 0.9.5) is saved in
  `testdata/herdr-schema/`; `internal/herdr/schema_test.go` checks every method,
  parameter, decoded field and event field the bridge uses against it (`internal/app/herdr_schema_test.go` the
  types that package decodes itself). A new herdr field or event the bridge reads goes into one of them too.

## Follow-ups (left open by the Go migration)

- **herdr-client edge cases** (kept from the TypeScript client it was ported from):
  1. Overlapping snapshots are applied in arrival order, so an older one answering last can
     overwrite a newer state (a rename, say). Fix: number the requests; for an older answer,
     only drain the event buffer.
  2. A worktree filled in from the cwd (herdr sent none) is treated as herdr's on the next fill:
     if that dir stops being a git checkout, the old worktree and branch show until the next
     snapshot. Fix: remember which worktrees were filled in and let git's answer replace them.
- **`custom_status` and `agent_message` were removed** (the bridge read them from panes and status
  events into an agent's `customStatus`/`message`, which a card showed as a dim line): herdr 0.9.5's
  schema has neither (protocol 22 has `state_labels`), so they were always empty. If herdr starts
  filling them (or `state_labels` turns out to carry such a line), they can come back: the fields on
  `RawPane`/`AgentInfo` and `applyEvent`, `internal/herdr/schema_test.go`'s field lists, the contract, the card.
- **Not verified before the switch** (watch in production): memory, threads and fds over days;
  recovery after the machine sleeps; the CLI account checks' allow side and `worktree remove`
  through a real orchestrator; `blocked` on the folder-trust prompt. Never run against a real
  herdr: linux/arm64 and macOS. Supporting macOS's account features needs `sysctl`
  (`kern.procargs2`, via `golang.org/x/sys/unix`) in place of `/proc`.
- **Headless on macOS**: no `/proc`, so no orphan scan (a child an earlier bridge left isn't found),
  and no Pdeathsig (only the shutdown ends a child). The same `sysctl` would fix the first.
