# internal/schedule

A Desk's schedules, its own `Logf`; the `Runner` asks the bridge through func fields: `Up`, `Queued`, `Queue`, `Drop`,
`Alert`, `Go`.

- A Desk's schedules (its config entry's `schedules`, read each minute, no restart; internal/app's `scheduler.go` has the
  routes; the
  guide page is `site/docs/*/guide/schedules.md`). Its `schedule.go` is pure: the fields and their rules
  (`Fields.Check`, for the file and the app alike; `Parse`, a Desk's list as written), the times (`when.next`: `at` HH:MM, or `every` n minutes from
  midnight or `between`'s start, on `days`, in `tz`, else the PC's), a check's lines (`checkLines`), what is new
  (`newLines`: what the last look that answered didn't have, and what an earlier run held back; a line gone from a look is forgotten), what the Desk gets (`dataLines`: 20 lines,
  4 KB, each `[yoicks] > `, data) and the wake-up (`message`: never `[yoicks] <word>: …`, the chat's worker
  notice). Its `runner.go` runs them from the minute's tick (app's `lookSchedules` reads the files, `desk.Schedules`, and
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
  `POST /api/orchestrators/:name/schedules/:id/run`, Run now (while the Desk runs; it answers with the result). The templates are
  `schedule.Templates` (GET /api/config's `orchestrators[].templates`, so their words stay out of the
  cold open's budget; built in: To-do watch, a `#!/bin/sh` script whose comments say what `"$YOICKS_BIN" todo-status <desk>`, its last line, does, every 60 minutes, waking on new lines). The app's sheet: web/src/schedules/CLAUDE.md.
- A Desk changes its own schedules with its `schedule` tool (internal/app's `headless_tools.go`, `server.deskSchedules`):
  `tool.go` is its pure part (`Change.Apply`: add, edit by id, remove, refused whole; `Text`, its answer: a line each,
  the removed ones as add takes them), saved through the app's save (`saveConfig`: `desk.Save` with `SchedulesEdit.ByDesk`,
  then the log, the PC's notification as that Desk's, the look). Its rules beside `Check`'s: an enabled schedule it adds or
  edits runs at most every `DeskEvery` (60) minutes; it removes none whose command is the user's (approved or written in
  Settings), nor one whose command was theirs while its change waits (`Kept`: desk.json's `approved_before`, beside the mark); a command it sets
  or changes is saved waiting for the user's approval (`Pending`: desk.json's `pending`, the command's `CommandHash`;
  `Config.Pending`, any mark holding it), and such a schedule runs nothing (`Config.runs`: no look, no Run now, 409
  `approval`, its records dropped, so it begins afresh once approved). A command it sets is printable ASCII, tabs and line
  breaks only (`shown`: any other script has what passes for sh's syntax): read in the app as it runs, and back from its editor unchanged. Only `PATCH /api/config`'s `schedules.approve`
  approves, naming by id the hash of the command as it is in that schedule (one that names none is a 409); the app's own command,
  new or changed, never waits.

## Security

- A schedule's check command can be set from the app, as everything of a schedule: the token already types into any
  pane, so it adds no power. What is kept: nothing else of a schedule goes into the command line, 30 s then its group
  killed, its output bounded and marked as data for the Desk (rules.md says so), never logged (nor the command, nor the
  instruction: the log has ids; a failure's last stderr line reaches the State and its alert), 6 wake-ups an hour on
  their own, and each save told on the PC with the schedules that got a new command.
- A Desk has no shell: a check command would give it one, so one it sets or changes waits for the user's approval in
  the app (above), bound to its exact text; no MCP tool takes an approval (`TestDeskScheduleTool`), and a Desk's bearer is
  no API token.
