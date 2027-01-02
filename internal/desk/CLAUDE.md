# internal/desk

The Desks' files and the bridge's configuration, over model, account, fsx and schedule, its own `Logf`: `config.go`
(`Config`, `OrchestratorDef`, `LaunchProfile`, `Load`, `ConfigFrom`, `Config.Fenced`, `FencedUnder`, `Tighten`,
`DataDir`, `DefaultStateDir`, `ParseProfiles`, `BillingVar`, `OrchestratorDef.Refused`), `desk.go` (a Desk's dir; its
header draws the layout), `orchestrator.go` (`EnsureDir`), `rules.go` (`Rules`, `SaveRules`, `RulesRev`), `view.go`
(`DiskConfig`, `RestartKeys`, `View`) and `edit.go` (`ConfigEdit`, `Save`); its refusals are `*model.LifecycleError`s,
which internal/app's thin routes (`desks.go`, `rulesRoute`) answer as they are. The routes' bodies and refusals:
`site/docs/en/reference/api.md`; the files, their keys and what waits for a restart: `reference/files.md`,
`reference/config.md`.

## Desks

A Desk (an orchestrator: config.json and the API keep that name) is a dir of its own, `<data>/desks/<name>/`,
typically one per Claude account; config.json keeps only their order, `desk_order`. The state's `orchestrators[]` is
built from the runners (internal/app's `clientState`): `paneId` `hl:<name>` while its child runs, `agents` its account's
agent panes.

- **Read as config.json's `orchestrators` were** (`withDesks`: desk.json's keys, the dir's name, env.json for its env),
  so `ConfigFrom`, `Schedules` and the view read them unchanged. A Desk whose files can't be read gets `unreadable` for
  its env: `OrchestratorDef.Problem`, its Start refused (`Refused`), its schedules run none and keep their records.
  Without any Desk there is one named `default` (`Prepare`, before `Load`, makes its dir).
- **desk.json's `color`** is one of `DeskColors`, which `TestDeskColorsInTheWeb` checks against the web's list and
  style.css's shades: change them together. `auto_compact`: `DefaultAutoCompact`, `MinAutoCompact`, `AutoCompactOK`.
- **`billing`, `command`, `tools`** (`parseRun`): by hand only, no route sets or shows them, and a save keeps them. A
  value of another shape is the Desk's `Problem`, never read as left out: its Start says so. Each waits for a restart
  (`RestartKeys`), as `applyDesks` doesn't take them up. With `tools` the bundled rules.md is written empty (`bundled`).
- **The orchestrator's cwd** (`orchestrator.go`, its header: CLAUDE.md, rules.md, local.md, `.claude/settings.json`) is
  written at the bridge's start and before each start, 0700, its files 0600 through `fsx.WritePrivate` (a symlink in
  their place is replaced, never written through); `local.md` is created once and never overwritten.
- **Only in a Desk that is there**: what goes in one makes a dir only through `fsx.MkdirIn` (`fsx.WriteIn`, the
  orchestrator's cwd, the rules' save), so a Desk taken out (`remove`: its dir moved to `<data>/removed/`) isn't made
  again before the restart, and a Start or a rules save of it is 409 `gone`; one deleted by hand has its child stopped
  at the minute's look (internal/app's `stopGoneDesks`).
- Trap: the orchestrator's Claude Code project dir may be under an older cwd's slug: `--resume` goes on in it
  (internal/app's `hasTranscript`).

## The configuration in Settings

- **`view.go`**: `GET /api/config` gives the files' values, not the running bridge's; `RestartKeys` compares the two
  (state `configStale`, looked at each minute and on each read; none while the file doesn't parse). Trap: a label that
  is only the name counts as none, so the entry a schedule's save makes for the default Desk isn't a change. An answer
  is built from one read of the files (`DiskConfig`, the rev over them all, `revOf`), so its rev, its values and its
  keys speak of the same content.
- **The restart** (`POST /api/bridge/restart`: internal/app's `restartRoute`, desks.go; the exec in serve.go): `Serve`
  ends as on a SIGTERM, then `syscall.Exec`s `selfExe serve`, so the pid (the pid file's), the log and the environment
  (herdr's plugin dirs) stay, and the Desks that ran are resumed. A stop asked for while it ends wins: no exec then, or
  `yoicks stop` would have signalled an image that is gone.
- **`edit.go`** (`Save`; internal/app's `configPatch` decodes the body with `DisallowUnknownFields`, logs and tells the
  PC): the file is edited as it is (`fsx.Object`), so what the form doesn't know stays where it was (edit.go's header).
  The Desks are edited as config.json entries: `readDeskTexts` lays them into the file's object, `apply` edits them,
  `splitDesks` takes them back out, each through `fsx.SaveText` with its own rev and its Desk's `backups/`. The write
  order: each Desk's env.json, then its desk.json (a new Desk's in a dir of another name, renamed once both are there;
  one there that is no Desk: 409), config.json last. An env.json taken empty is written `{}`: a save never deletes.
- `SchedulesEdit.ByDesk` (a Desk's own save, its `schedule` tool, internal/app's `saveConfig`) is never decoded from a
  request; `schedules.approve` is the user's approval by id (internal/schedule's `Pending` and `Kept`).
- What a save refuses or keeps (`check`, `envEditError`, `profileEditError`, `publicURLError`): their comments, and the
  docs. A save that changes nothing writes, logs and tells nothing. `canary` on is the key's absence, off `"canary":
  false`, as the canary script greps for it. A save is logged by its keys, told on the PC (`notification.show`, never
  for e2e's `wc-` Desks) and followed by `checkConfig`, so `configStale` and Settings' banner say what needs the
  restart; `repos`, `auto_compact` (taken up by internal/app's minute look and `applyDesks`) and `color` need none.
- **`rules.go`**: a Desk's `local.md` (and the bundled rules.md, which every Desk but one with `tools` gets as it is); no
  request carries a path, only an orchestrator's name; a `local.md` the user made a symlink reads as not editable, its
  target never read; the log gets the byte count, never the text.
- What every Desk gets is pinned by `orchestrator_test.go`'s `TestOrchestratorGolden` (`testdata/orchestrator-golden/`;
  `go test ./internal/desk -run TestOrchestratorGolden -update` rewrites it, only for an intended change).

## Security

- The web UI edits files only through routes that name what they edit (an orchestrator's `local.md`; a Desk's desk.json
  and env.json, their `schedules`; config.json's `canary`, `public_url`, `launch_profiles` and `desk_order`), never a path, and only whole, through `fsx.SaveText` (above), and
  only regular files: a symlink in such a file's place is neither followed nor replaced. In config.json it can set no
  other key: not where the bridge listens (a mistake there leaves the phone outside), not `notify_url`. `public_url` is
  where the connect link sends the token: only an http(s) address, and its save is told on the PC with the address. A
  Desk's env is in its env.json (0600, in its 0700 dir, never config.json or desk.json), its other variables write-only from the app: `GET /api/config` has their names, a save sets one anew or
  takes one out (typed in a password field), and no answer, log line or notification ever carries a value; what a Start refuses (billing variables,
  a home of its own, a relative `CLAUDE_CONFIG_DIR`: the app takes only paths from / or ~/) can't be set there, and a Desk's env is still checked at each Start. **The token is the boundary**
  (the user's decision): whoever has it can already make a Desk or a worker run anything and type into any pane, so
  the app holds back nothing that would only matter once the token is out (a profile's program, `PATH`, a proxy);
  what it keeps is for mistakes (the masked values, the backups, the rev check, the restart that can't lock out).
  Every config save is told on the PC. It never reads or writes: the token, an `.mcp.json`, any login or credential
  file, Claude Code's settings (an account's, a repository's, an orchestrator's `settings.local.json`: `env` may hold
  secrets, `hooks` run commands), an `.envrc` (shell code, and `direnv allow` is the user's approval), or anything of the
  user's own setup outside the plugin. What a save wrote is never logged (`bridge.log` gets the file and its size).
