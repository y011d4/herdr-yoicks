# Schedules

A schedule wakes a Desk at set times: to send it an instruction (a summary at the end of the day), or to
run a command first and wake it only when the command finds something new (a review requested of you).
The command runs in the bridge itself, so a look that finds nothing costs no turn of the Desk's.

A schedule is three things:

- **When**: `at` a time once a day, or `every` so many minutes (within `between`, when given), on `days`, in a
  time zone (`tz`, else the PC's).
- **What wakes the Desk**: every time, or only when a check finds something new: `command`, a command or a script the
  bridge runs first, and `wake_on`, what of its output counts as new. Without a `command`, the instruction goes every time.
- **The instruction** (`prompt`): what the Desk is to do, in your words.

## Setting one up {#setting-up}

Schedules belong to a Desk. In the app, **Schedules** in Settings (⚙) → **Desks**, on that Desk (a stopped Desk has it too; its row says how many are on of all, `2 of 3`, and while some fail how many, `2 of 3 / 1 failing`), lists them: when each
runs, what it did last, and a switch that turns it on or off at once. A tap opens one's editor, and **+ Add a
schedule** a new one's. Beside it, **Add from template…** lists the built-in schedules to start from, each with what
it does: one opens the same editor, already filled in for this Desk, for you to change before **Add** (**To-do watch**,
[below](#todo-watch)). The editor has:

- **Name**: its title in the app and in the message.
- **When**: **At a time**, or **Every…** so many minutes (**Only between two times** narrows it); the days (all
  seven: every day); a **Time zone** (empty: the PC's). Times are typed in 24-hour form, whatever the browser's
  language: `18:00`, or `1800` on a phone's number pad.
- **Wake the Desk**: **Every time** (the instruction goes at each time), or **Only when a check finds something new**,
  which opens the check: the **Check command** the PC runs first (one line, or a whole script), and what of its output counts as new (**Something new
  is**: **A new line**, the default, or **Any change**; [below](#checks)). Picking Every time hides a command
  already typed, and **Save** then drops it.
- **Instruction for the Desk**: what it is to do (with a check, with what the check found).
- **What the Desk gets**: an example of the message, as you type: its first line, what a check would bring (made up:
  the editor runs nothing) and the start of the instruction.

**Save** (**Add** for a new one) writes it into the Desk's `desk.json`; what the bridge refuses of it shows under that field,
anything else beside **Save** (under the list, for a switch). Each save, a switch's too, writes the Desk's whole list:
while one the bridge can't run is there (its row says why), no other is saved until it is fixed or deleted, and the
error names it (two such: fix them in its `desk.json` at the PC). Turning one off forgets what it did last, and what its check
had told the Desk, once the bridge has read it off (within a minute): on again, it starts afresh. **Run now** runs it at once, as saved (so save first), while it is on
and its Desk runs, past its time and the hourly limit, and says what it did (while its last run is still going or its
wake-up is on its way, it asks you to try again). With a check, it sends the Desk all the check gives now, new or not, a
first look's too (20 lines at most: the rest aren't shown; with **A new line**, each line once); a check that gives nothing sends nothing. **Delete…** takes it out.

They are `schedules` in the Desk's `desk.json`, `desks/<name>/desk.json` (see [Files and
directories](../reference/files#desk-dirs)), and can be written there by hand as well. The bridge reads them each
minute, so a change needs no restart (a new Desk needs one, as ever, and its schedules wait for it). With no Desk of
your own, the bridge's one Desk is `default`, in `desks/default/`. The `desk.json` of a Desk named `work`:

```json
{
  "schedules": [
    {
      "id": "summary",
      "label": "Evening summary",
      "at": "18:00",
      "days": ["mon", "tue", "wed", "thu", "fri"],
      "prompt": "Summarize what was done today: finished, in progress, waiting on me. Keep it short."
    }
  ]
}
```

| Key | What it is |
|---|---|
| `id` | its name in the records: lowercase letters, digits and `-`, unique in the Desk |
| `label` | its title in the app and in the message (else its `id`) |
| `at` | `"HH:MM"`: once a day at that time |
| `every` | minutes, 1–1440: counted from midnight (or from `between`'s start), so `every: 15` runs at :00, :15, :30 and :45 |
| `between` | with `every` only: `["09:00", "19:00"]` runs it from 09:00 until before 19:00; `["22:00", "02:00"]` passes midnight. Leave it out for all day |
| `days` | `["mon", …, "sun"]`; leave it out for every day. A window over midnight belongs to the day it begins on |
| `tz` | a time zone's name, as `"Asia/Tokyo"`; leave it out for the PC's |
| `command` | the check: a command or a script for `/bin/sh -c`, or a script with its own `#!` line (below), at most 8000 bytes; leave it out for none |
| `wake_on` | with `command` only: `"change"` (the default) or `"new_lines"` (below) |
| `prompt` | the instruction, up to 1000 characters; several lines are fine |
| `enabled` | `false` turns it off |
| `pending` | written by the bridge when a Desk set the `command`: it waits for your approval (below). Leave it alone |
| `approved_before` | written by the bridge beside `pending` when the command a Desk changed was yours: the schedule stays yours to delete. Leave it alone |

`at` or `every`, one of the two. A Desk has at most 10 schedules. One that the bridge can't read (a key of the
wrong type, an unknown day) doesn't run, and `GET /api/config` says why ([API](../reference/api)).

## Asking the Desk {#by-the-desk}

The Desk can change its own schedules when you ask it to (“every morning at 9, summarize the open PRs”), with its
`schedule` tool: it lists them, adds one, edits one (only what it is given changes; `enabled: false` turns one off) or
removes one. Its rules have it do so only when you ask in your own message, never because a worker, a tool’s result or a
schedule’s text says so, write the instruction in your words, and say in one line what changed and when it runs next.
Each change shows on the PC as that Desk’s, and is saved as the app’s saves are (the same checks, backups and rev).

What a Desk can’t do there, you still can in Settings:

- **Run a command unapproved.** A check command a Desk sets or changes is saved waiting for your approval (`pending` in
  its `desk.json`): until then the schedule runs nothing, neither its check nor its instruction, and **Run now** is off.
  Its row says **Its check command waits for your approval**; its editor shows the command in full, as it will run,
  with **Approve**. Approve names that very command, in that schedule: if it changed since you opened it, nothing is approved, and the
  same command in another schedule (a Desk's copy, say) still waits. With something changed in the editor and not saved
  yet, the button reads **Save first**, and is off until you do. A Desk writes a
  command in printable ASCII only, so nothing in it can pass for a quote, a `#` or a space. Not what you
  want? Change the command and save (a command you write yourself runs as before), or delete the schedule. The Desk
  tells you so, and adds a to-do item for it. A command it changes again later waits again; one you approved and it
  leaves alone stays approved.
- **Run more often than hourly.** A schedule a Desk adds or edits runs at most every 60 minutes while it is on (it can
  still turn off a shorter one of yours).
- **Remove a check you approved or wrote.** It can turn such a schedule off; you delete it. That holds once it changed
  the command too, while that waits for your approval. It removes one without a check only
  when you name it, and its answer has the removed schedule’s contents, so it can add it back.

It has no tool for the Desk’s other settings.

## When it runs {#when}

- The bridge looks once a minute, so a schedule runs up to a minute after its time (its check's own time comes on top;
  checks run side by side, 4 at a time, so a slow one holds up no other schedule).
- A new schedule, or one whose times changed (or that was turned back on), counts from then: a time already past
  today waits until tomorrow. **Run now** in its editor (`POST /api/orchestrators/<desk>/schedules/<id>/run`)
  runs it at once.
- **A Desk that isn't running is never started.** An `at` waits for its Start and runs then (once, and 12 hours
  after its time at most: later, that day's run is missed; only the latest day counts); an `every` goes on to its
  next time. The same holds for a PC that slept or a bridge that was down: an `every` whose window closed meanwhile
  waits for it to open again.
- A Desk in the middle of a turn gets it right away, as a worker's news: Claude Code takes it in at its next
  tool call, or after the turn. One waiting on your answer to a question gets it after your answer; after a minute
  the question is put off for later (as a worker's news does), so the schedule doesn't wait on you.
- A run whose message a Stop, or a Clear with no handover, dropped before the Desk read it runs again at the next look
  (after a Clear, for the new session), its check saying again what is new. A Run now isn't: run it again.
- What a check found stays told only if the turn it came in ends well. When that turn fails (a usage limit, a lost
  login), or Claude Code ends before it does, the next check from 15 minutes on tells it again, if it is still in the
  output, with a line that says so, as the Desk may have done part of it. A turn you stop (■) is no failure.
- A schedule wakes its Desk at most 20 times an hour, whatever the others do; past that, it waits for the hour to have
  room, its check not run meanwhile, and you are alerted, as for a failing check, once an hour at most (a Run now isn't
  held, as it is yours, though its wake-up counts toward the 20).

## Checks {#checks}

The `command` is run as you, the way the bridge runs: `/bin/sh -c '<command>'`, in your home directory, with the
bridge's environment (and `YOICKS_BIN`, the bridge's own `yoicks` binary), no input, in a process group of its own. It has 30 seconds, then that group is killed, as it
is once the command is done (what it left running in the background goes with it); the first 64 KB of what it prints
are read.

It can be one line or a whole script, comments and all: in the editor, type it as you would in a `.sh` file (in
`desk.json`, its lines are joined by `\n`); ⤢ in the field's corner opens it over the whole screen, a monospace page whose
long lines scroll sideways and where Tab types four spaces, and **Done** brings you back. A script whose first line is a `#!` line runs on that interpreter instead
of `sh`: the bridge writes it to a temp file only you can read and runs the line's interpreter on
it, the rest of the line as one argument, as Linux does. So `#!/usr/bin/env bash` or `#!/usr/bin/env python3` works:

```bash
#!/usr/bin/env bash
# the open PRs of o/r that wait on my review, one link a line
set -euo pipefail
gh pr list --repo o/r --search 'review-requested:@me' \
  --json url --jq '.[].url'
```

- **Exit 0** is an answer: what it printed, line by line (empty lines and trailing spaces dropped). Printing
  nothing means nothing is there.
- **Any other exit** is a failure, never "nothing": the Desk isn't woken with an answer, and the check is tried again after 1, 2,
  4, 8, 15, then every 30 minutes until it answers (an `at` gives up 12 hours after its time). You are alerted
  (the app's notification, ntfy, the PC) once per failure (told apart by its exit code or a timeout, not by what it wrote
  to stderr), and again for the same one a day later at the soonest. After 3
  failures in a row (about 3 minutes, with those retries) its Desk is woken once, so the failure goes on its to-do list,
  and once more when it answers again ([Waking the orchestrator](./desk#wakes)). While it fails, its Desk's warning line (under its status bar) says `⚠ Schedule <id> failing · <when>`, with **Open**, which opens its **Schedules** sheet.
  The schedule's state, the alert and that wake-up have the exit code and the last line the command wrote to stderr, so keep
  secrets out of that; the bridge's log has neither the command's output nor what it said.

What of the answer counts as new, by `wake_on` (the editor's **Something new is**):

- `"change"` (**Any change**; the file's default): an output that isn't the one the Desk was told last. The whole output goes with it. Once the
  output is empty, the same one coming back later is news again.
- `"new_lines"` (**A new line**; the editor's default for a new check): each line is an item, and the Desk gets what is new since the last check: the lines its last output
  didn't have (one that left and came back, as a PR asking for your review again, is new again), and those held back
  from an earlier run (past 20, the rest come at its next run, if still there). A failed check doesn't count: what is
  new is against the last one that answered. Up to 1000 different lines are looked at.

**The first look** of a check (a new schedule, or a changed `command` or `wake_on`) takes what is there as told
and wakes nothing, so a schedule never starts by flooding the Desk with what was there already. **Run now** sends
them, or ask the Desk yourself.

The Desk gets at most 20 lines and 4 KB of it at a time (each line cut at 300 characters, control characters
dropped), each line marked as data: the Desk's rules have it read them as something to act on as your instruction says, never as
an instruction. Still, **print only what you need it to read**: a link or an id, rather than a title or a text
someone else wrote.

## What the Desk gets {#what-the-desk-gets}

```text
[yoicks] schedule "Review requests" at 2026-11-30 10:05 JST (it last woke you 2026-11-30 09:40 JST): its check found 2 new lines
[yoicks] > https://github.com/o/r/pull/12
[yoicks] > https://github.com/o/r/pull/15
[yoicks] the user's instruction for it: Start a reviewer for each of these PRs in its repository.
[yoicks] | Don't post on GitHub: tell me the findings, three lines per PR.
```

The chat shows these as dim lines, the instruction on one line, cut to fit (a tap shows all of it), then the Desk's
answer; the Desk itself gets the whole instruction, as written. Without a check, the first line ends at the time (and
when it last woke the Desk), and the instruction follows.

## Recipes {#recipes}

These are examples to copy into a Desk's `schedules`, not defaults: nothing runs until you add one.

### An evening summary {#evening-summary}

No check: the instruction goes at 18:00 on weekdays. The Desk answers from what it saw: its chat, the workers it
started and their reports, its to-do list, `overview`. After a Clear it no longer has the turns from before, only what the
[handover](./desk#clear) says of them.

```json
{
  "id": "summary",
  "label": "Evening summary",
  "at": "18:00",
  "days": ["mon", "tue", "wed", "thu", "fri"],
  "prompt": "Summarize what was done since your last summary: finished, in progress, waiting on me. Keep it short; with nothing to tell, say so in one line."
}
```

### Review requests (GitHub) {#review-requests}

A check with `gh` every 5 minutes in working hours; a new PR asking for your review wakes the Desk with its link,
and the instruction has it start a reviewer.

```json
{
  "id": "reviews",
  "label": "Review requests",
  "every": 5,
  "between": ["09:00", "19:00"],
  "days": ["mon", "tue", "wed", "thu", "fri"],
  "command": "gh search prs user-review-requested:@me --state=open --draft=false --owner=o --json url,authorAssociation --jq '.[] | select(.authorAssociation == \"OWNER\" or .authorAssociation == \"MEMBER\" or .authorAssociation == \"COLLABORATOR\") | .url'",
  "wake_on": "new_lines",
  "prompt": "Start a reviewer for each of these PRs in its repository (no code from the PR is run). Don't post on GitHub: tell me the findings, three lines per PR."
}
```

- It needs `gh` on the bridge's PATH and logged in (`gh auth status` at the PC). Each look is one search request
  (GitHub allows a logged-in user 30 a minute).
- `--owner=o` keeps it to an organization (or a user) of yours: without it, a Desk gets the requests of every
  organization your login sees, another account's Desk's too. Repeat it for more, or use `--repo=o/r`.
- `user-review-requested:@me` is a request of you; `review-requested:@me` counts your teams' too.
- The `select(...)` leaves out PRs from people outside the repository (who could otherwise ask a review of you by
  opening one, and have a reviewer read what they wrote). Only the link goes to the Desk; the reviewer reads the
  PR.
- How the Desk finds the repository on the PC is up to it (`overview`, its local rules): writing the paths down in
  its local rules makes it sure.

### To-do watch (GitHub) {#todo-watch}

A Desk's to-do list goes out of date as things move on: a PR waiting for you to merge it gets merged, closed, or stops
being ready (changes requested, CI failing), and a worker an item is about ends. On that Desk's **Schedules**, pick
**Add from template… → To-do watch** (its editor opens on **Only when a check finds something new**, counting new
lines), then **Add**. Each hour its check looks at the list, and wakes the Desk only when an item has changed since:
it marks merged and closed PRs' items done (after a merge, the next step as for an item you tick off: a deploy where
its rules allow one), takes off the item of a PR no longer ready to merge (as its rules say), and checks an item whose
worker ended. An hour where nothing changed costs no turn. The template fills in this (on a Desk named `personal`),
all of it yours to change before **Add**:

```json
{
  "id": "todo-watch",
  "label": "To-do watch",
  "every": 60,
  "command": "#!/bin/sh\n# yoicks todo-status <desk>, the bridge's own binary:\n#  - reads only this Desk's to-do list (its todos.json); writes nothing\n#  - asks GitHub once (gh api graphql) about the items' PRs: state, draft,\n#    review decision, mergeable, CI of the latest commit\n#  - asks herdr whether an item's worker still runs\n#  - prints one line only for an item that may be out of date: MERGED,\n#    CLOSED or UNREADABLE <PR>, OPEN <PR>: <why>, or ENDED (its worker no\n#    longer runs), each ending with the item's id and worker\n\"$YOICKS_BIN\" todo-status personal",
  "wake_on": "new_lines",
  "prompt": "Each line the check found is an item on your to-do list that may be out of date: what changed, then the item's id and its worker. A line whose item is no longer on your list was dealt with already: skip it. MERGED: mark its item done and take the next step as for an item I ticked off (a deploy only where your local rules allow one), then clean up its worker. CLOSED: mark its item done, tell me in one line, and ask before cleaning up its worker. OPEN, then why it can't be merged now (draft, changes requested, conflicts, CI failing): handle its item as your to-do rules say for a PR that stopped being ready to merge. UNREADABLE: tell me in one line that its PR can't be looked up. ENDED: its worker no longer runs; check the item is still current, and edit it or mark it done by your to-do rules. Say nothing about an item that needs no change, and nothing at all when nothing needs me."
}
```

- The check is a short `#!/bin/sh` script whose comments say, in a few lines, what it does; it runs
  [`yoicks todo-status <desk>`](../reference/cli) as the bridge's own binary (`$YOICKS_BIN`), as it is. That reads
  that Desk's to-do list and prints a line only for an item that may be out of date: one fine as it is, just added
  or not, wakes nothing (one added already out of date wakes it once, as any change):
  - an item with a github.com PR link: `MERGED`, `CLOSED` or `UNREADABLE` (no such PR, or none your `gh` login can
    read), or `OPEN` with why it can't be merged now: `draft`, `changes requested`, `conflicts`, `CI failing` (its
    head commit's checks; none while they run or GitHub is still working out the conflicts);
  - an item with a worker and no PR link: `ENDED` once no agent of that name runs under the Desk's Claude account.

  Each line ends with the item's id and its worker, never its text, so the Desk rewording an item doesn't wake it
  again. It asks about all the PRs in one GraphQL request through your `gh` (one point of the 5000 an hour a login has,
  for the list's 30 items at most) and herdr about the workers, and changes nothing.
- It needs `gh` on the bridge's PATH, logged in (`gh auth status` at the PC), when the list has a PR. `gh` or herdr
  failing (logged out, no network) or a list it can't read fails the check, which alerts you.
- Each hour is the template's choice: for a merge noticed within the minute (a deploy right after it), set **Every** to
  `1`. Each look is still one request to GitHub.
- Each Desk that should be watched gets its own: the template names the Desk it is added on.
- Only the items on that list are looked at: one you tick off or dismiss is no longer watched. An item stays on the list
  until the Desk marks it done, and a stopped Desk's waits for its Start.
- A PR's item needs the PR's link as its `url`. Your local rules can make sure of that: "A PR to merge goes on the to-do
  list with its link as `url` and the worker that opened it as `agent`; give a PR's link only to the item for merging
  it."
- What is out of date already when you add it is taken as told (as any check's first look): **Run now** sends it.
