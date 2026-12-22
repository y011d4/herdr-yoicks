# internal/desk

The Desks' files and the bridge's configuration, over model, account, fsx and schedule, its own `Logf`: `config.go`
(`Config`, `OrchestratorDef`, `LaunchProfile`, `Load`, `ConfigFrom`, `Config.Fenced`, `FencedUnder`, `Tighten`, `DataDir`, `DefaultStateDir`,
`ParseProfiles`, `BillingVar`, `OrchestratorDef.Refused`), `desk.go` (a Desk's dir), `orchestrator.go` (`EnsureDir`),
`rules.go` (`Rules`, `SaveRules`, `RulesRev`), `view.go` (`DiskConfig`, `RestartKeys`, `View`) and `edit.go`
(`ConfigEdit`, `Save`); its refusals are `*model.LifecycleError`s, which internal/app's thin routes (`desks.go`) answer
as they are.

- **Desks** (orchestrators: config.json and the API keep that name): each a dir of its own, `<data>/desks/<name>/` (desk.go): its `desk.json` (`label`, `repos`,
  `schedules`, `auto_compact`: the tokens past which the bridge compacts it early, `DefaultAutoCompact` when absent or
  under `MinAutoCompact` but 0, off; `AutoCompactOK`; `color`: its color in the app, one of `DeskColors`, else none, which
  `TestDeskColorsInTheWeb` checks against the web's list and style.css's shades) and `env.json`, their order config.json's `desk_order`.
  `orchestrator.go` writes its orchestrator's cwd, `<data>/desks/<name>/orchestrator/` (data = `$XDG_DATA_HOME` or
  `~/.local/share`, + `herdr-yoicks`: `desk.DataDir`; 0700, its files written 0600 through `fsx.WritePrivate`, so a symlink in
  their place is replaced, never written through) at bridge start and before each start: CLAUDE.md
  (imports rules.md, then the user's local.md, which is created once and never overwritten),
  rules.md (the bundled `orchestrator/rules.md`) and `.claude/settings.json` (agent view off, `disableAgentView`; no
  permissions: its tools are on its command line). Each runs as the bridge's own child (internal/app's headless runner), with the entry's
  `env`, from its Desk's Start (`POST /api/orchestrators/:name/start`). Without
  any Desk, there is one named `default` (`desk.Prepare` makes its dir). Typically one per Claude account. The state's `orchestrators[]` is built
  from the runners (`clientState`): `paneId` `hl:<name>` while its child runs, `agents` its account's agent panes.
- `desk.go` — a Desk's own dir, `<data>/desks/<name>/` (`OrchestratorDef.Desk`,
  0700): `desk.json` (its config entry but its name and env) and `env.json` (its env), each 0600,
  `state/` (`session.json`, `mcp.json`, `todos.json`, `schedules.json`, 0600; `StateFile`), `backups/` (`desk.json/`,
  `env.json/`, `local.md/`) and `orchestrator/`, its orchestrator's cwd (`Dir`). The dirs of `desks/` with a `desk.json`
  are the Desks (`readDesks`, a name `nameRE` takes; in config.json's `desk_order`, the rest by name); what
  reads a config sees them as config.json's `orchestrators` were (`withDesks`: desk.json's keys, the dir's name, env.json
  for its env), so `ConfigFrom`, `Schedules` and the view read them unchanged, and a Desk whose files can't
  be read gets `unreadable` for its env: `OrchestratorDef.Problem`, its Start refused (`Refused`), its schedules run
  none and keep their records. What goes in a Desk makes only a dir in one that is there (`fsx.MkdirIn`: `fsx.WriteIn`, the
  orchestrator's cwd, the rules' save), so a Desk taken out (`remove`: its dir moved to `<data>/removed/<name>-<time>/`
  by the `PATCH /api/config` that takes it out, once stopped) isn't made again before the restart, and a Start or a rules
  save of it is 409 `gone`; one deleted by hand has its child stopped at the minute's look (app's `stopGoneDesks`).
  `Prepare` (Serve, before `Load`) makes the bridge's default a Desk where data has none. The orchestrator's
  Claude Code project dir may be under an older cwd's slug: `--resume` goes on in it (`hasTranscript`)
- `config.go`: the config (it also parses `launch_profiles`, `ParseProfiles`, merged over built-in defaults)
- `view.go` (internal/app's `desks.go` the routes) — config.json and the Desks for the app's Settings. `GET /api/config` (`View`): the files' values (not the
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
- `edit.go` (`Save`; internal/app's `configPatch` decodes the body, logs and tells the PC) — `PATCH /api/config {baseRev,
  canary?, publicUrl?, orchestrators?, launchProfiles?, schedules?}`: the only keys the app can set (`DisallowUnknownFields`: never `host`, `port` or `notify_url`). `schedules.approve` is the
  user's approval of commands a Desk set, by id (internal/schedule's `Pending`: desk.json's `pending` mark, and `Kept`: its
  `approved_before`); `SchedulesEdit.ByDesk`, a
  Desk's own save (its `schedule` tool, internal/app's `saveConfig`), is never decoded from a request. `publicUrl` is where the connect
  QR sends the token (`publicURLError`: http(s), no user, no `?` or `#`; stored as the bridge reads it), and its save is
  told on the PC with the address. The Desks are edited as if they were config.json's `orchestrators` entries: `readDeskTexts`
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
  read by the app alone, through `GET /api/config` (absolute, `OrchestratorDef.Repos`), so no restart key); its `autoCompact` (`0`
  or from `MinAutoCompact`; the default takes the key out, one equal to what the bridge reads stays as written) is read
  again by internal/app's minute look and as the save answers (`applyDesks`), so no restart key either, and so is its `color`
  (`""` takes the key out, any other than `DeskColors`' a 400; the State's `orchestrators[].color`); `canary` on is the key's absence, off `"canary": false`, as the script
  greps it. A save is logged by its keys, told on the PC (`notification.show`, never for a preview's `wc-` Desks), and
  followed by `checkConfig`, so the State's `configStale` and Settings' banner say what needs the restart.
- `rules.go` (over `fsx.SaveText`): a Desk's rules (`Rules`, `SaveRules`; internal/app's `rulesRoute` the route), `GET /api/orchestrators/:name/rules` (`{local, rev, editable, builtin}`: its `local.md`, and
  the bundled rules.md, which every Desk gets as it is) and `PUT` `{text, baseRev}` (UTF-8, 64 KB, LF, a final newline; 409
  `conflict` with the file as it is; the log gets the byte count, never the text). No request carries a path: the
  file is its orchestrator's `local.md`, the name checked against the configured ones (a `local.md` the user made a
  symlink reads as not editable, empty: its target is never read).
- Every Desk gets `orchestrator/rules.md` as bundled; what it gets is pinned by `orchestrator_test.go`'s
  `TestOrchestratorGolden` (`testdata/orchestrator-golden/`; `go test ./internal/desk -run TestOrchestratorGolden -update`
  rewrites it, only for an intended change).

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
