# internal/schedule

A Desk's schedules, its own `Logf`: `schedule.go` (pure: the fields and their rules, `Fields.Check` for the file and
the app alike, `Parse`; the times, `when`; a check's lines and what of them is new; what the Desk gets, `dataLines`;
the wake-up, `message`; the templates), `runner.go` (the `Runner`: the minute's `Look`, `RunNow`, the records in its
Desk's `state/schedules.json`), `check.go` (`runCheck`: how a check's command runs) and `tool.go` (pure: a Desk's own
changes). Each file's header and comments have its rules and limits; what the user sees is `guide/schedules.md`, the
routes and State `reference/api.md`. internal/app's `scheduler.go` has the routes and reads the files each minute
(`lookSchedules`, and `lookSoon` after a save); the app's sheet: web/src/schedules/CLAUDE.md.

- The `Runner` asks the bridge only through func fields (`Up`, `Queued`, `Queue`, `Drop`, `Alert`, `Go`). A wake-up goes
  into its Desk's own queue (internal/app's `queueSchedule`), as a worker's, and is marked told once written (`onWoke` →
  `Written`, under that queue's lock). A look never holds `r.mu` across a hook, so it finds a wake-up either still
  queued (`Queued`) or marked; neither: a Stop or Clear dropped it, and the run is due again (`settle`). A schedule
  turned off or taken out takes its own back (`Drop`).
- What a check's wake-up told keeps its message's uuid (`Turn`) until that message's turn has ended well (`onWokeEnd` →
  `Ended`; which turn was given which message: internal/app's `givenOver`). One that failed, or that the bridge or claude
  didn't outlive (`New`), leaves it untold.
- The State's list (`Views`) is the last look's, so `newServer` takes the files' first (`TakeDefs`, nothing run); a
  config.json that doesn't parse runs none and keeps the records.
- The templates (`schedule.Templates`) go out in `GET /api/config`'s `orchestrators[].templates`, so their words stay
  out of the cold open's budget. Built in: To-do watch (`todoWatchCheck`: a `#!/bin/sh` script whose comments say what
  its last line, `"$YOICKS_BIN" todo-status <desk>`, does; internal/cli's note).

## A Desk's own changes

A Desk changes its schedules with its `schedule` tool (internal/app's `headless_tools.go`, `server.deskSchedules`),
saved as the app's saves are (`saveConfig`: `desk.Save` with `SchedulesEdit.ByDesk`, then the log, the PC's
notification as that Desk's, the look). `Change.Apply` is refused whole. Beside `Check`'s rules:

- an enabled schedule it adds or edits runs at most every `DeskEvery` (60) minutes;
- it removes none whose command is the user's (approved, or written in Settings), nor one whose command was theirs
  while its change waits (`Kept`: desk.json's `approved_before`, beside the mark);
- a command it sets or changes is saved waiting for the user's approval (`Pending`: desk.json's `pending`, the command's
  `CommandHash`; `Config.Pending`), and such a schedule runs nothing (`Config.runs`: no look, no Run now, 409
  `approval`; its records dropped, so it begins afresh once approved). Only `PATCH /api/config`'s `schedules.approve`
  approves, naming by id the hash of the command as that schedule has it (one naming none is a 409); the app's own
  command, new or changed, never waits;
- a command it sets is printable ASCII, tabs and line breaks only (`shown`: any other script has what passes for sh's
  syntax), so the app shows it as it runs and its editor sends it back unchanged.

## Security

- A schedule's check command can be set from the app, as everything of a schedule: the token already types into any
  pane, so it adds no power. What is kept: nothing else of a schedule goes into the command line, 30 s then its group
  killed, its output bounded and marked as data for the Desk (rules.md says so), never logged (nor the command, nor the
  instruction: the log has ids; a failure's last stderr line reaches the State and its alert), 20 wake-ups an hour
  by each on its own (then held, the user alerted), and each save told on the PC with the schedules that got a new command.
- A Desk has no shell: a check command would give it one, so one it sets or changes waits for the user's approval in
  the app (above), bound to its exact text; no MCP tool takes an approval (`TestDeskScheduleTool`), and a Desk's bearer is
  no API token.
