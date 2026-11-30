# Schedules

A schedule wakes a Home at set times: to send it an instruction (a summary at the end of the day), or to
run a command first and wake it only when the command finds something new (a review requested of you).
The command runs in the bridge itself, so a look that finds nothing costs no turn of the Home's.

A schedule is three things:

- **When**: `at` a time once a day, or `every` so many minutes (within `between`, when given), on `days`, in a
  time zone (`tz`, else the PC's).
- **A check** (optional): `command`, a command line the bridge runs, and `wake_on`, what of its output wakes
  the Home. Without one, the instruction goes at its time.
- **The instruction** (`prompt`): what the Home is to do, in your words.

## Setting one up {#setting-up}

Schedules belong to a Home. In the app, **Schedules** in Settings (⚙) → **Homes**, on that Home (a stopped Home has it too; its row counts them, or says `n · failing`), lists them: when each
runs, what it did last, and a switch that turns it on or off at once. A tap opens one's editor, and **+ Add a
schedule** a new one's. Beside it, **Add from template…** lists the built-in schedules to start from, each with what
it does: one opens the same editor, already filled in for this Home, for you to change before **Add** (**PR merges**,
[below](#pr-merges)). The editor has:

- **Name**: its title in the app and in the message.
- **When**: **At a time**, or **Every…** so many minutes (**Only between two times** narrows it); the days (all
  seven: every day); a **Time zone** (empty: the PC's). Times are typed in 24-hour form, whatever the browser's
  language: `18:00`, or `1800` on a phone's number pad.
- **Check** (optional): the command, and what of its output **wakes the Home**: **A changed output** or **New
  lines** (below).
- **Instruction**: what the Home is to do.

**Save** (**Add** for a new one) writes it into `config.json`; what the bridge refuses of it shows under that field,
anything else beside **Save** (under the list, for a switch). Each save, a switch's too, writes the Home's whole list:
while one the bridge can't run is there (its row says why), no other is saved until it is fixed or deleted, and the
error names it (two such: fix them in `config.json` at the PC). Turning one off forgets what it did last, and what its check
had told the Home, once the bridge has read it off (within a minute): on again, it starts afresh. **Run now** runs it at once, as saved (so save first), while it is on
and its Home runs, past its time and the hourly limit, and says what it did (while its last run is still going or its
wake-up is on its way, it asks you to try again); **Delete…** takes it out.

They are `schedules` in the Home's entry of `config.json` (see [Configuration](../reference/config)), and can be
written there by hand as well. The bridge reads them each minute, so a change needs no restart (a Home new to the
file needs one, as ever, and its schedules wait for it). With no Home configured, the bridge's one Home is
`default`: its entry is `{"name": "default", "schedules": [ … ]}`.

```json
{
  "orchestrators": [
    {
      "name": "work",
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
  ]
}
```

| Key | What it is |
|---|---|
| `id` | its name in the records: lowercase letters, digits and `-`, unique in the Home |
| `label` | its title in the app and in the message (else its `id`) |
| `at` | `"HH:MM"`: once a day at that time |
| `every` | minutes, 1–1440: counted from midnight (or from `between`'s start), so `every: 15` runs at :00, :15, :30 and :45 |
| `between` | with `every` only: `["09:00", "19:00"]` runs it from 09:00 until before 19:00; `["22:00", "02:00"]` passes midnight. Leave it out for all day |
| `days` | `["mon", …, "sun"]`; leave it out for every day. A window over midnight belongs to the day it begins on |
| `tz` | a time zone's name, as `"Asia/Tokyo"`; leave it out for the PC's |
| `command` | the check: a command line for `/bin/sh -c` (below); leave it out for none |
| `wake_on` | with `command` only: `"change"` (the default) or `"new_lines"` (below) |
| `prompt` | the instruction, up to 1000 characters; several lines are fine |
| `enabled` | `false` turns it off |

`at` or `every`, one of the two. A Home has at most 10 schedules. One that the bridge can't read (a key of the
wrong type, an unknown day) doesn't run, and `GET /api/config` says why ([API](../reference/api)).

## When it runs {#when}

- The bridge looks once a minute, so a schedule runs up to a minute after its time (its check's own time comes on top;
  checks run side by side, 4 at a time, so a slow one holds up no other schedule).
- A new schedule, or one whose times changed (or that was turned back on), counts from then: a time already past
  today waits until tomorrow. **Run now** in its editor (`POST /api/orchestrators/<home>/schedules/<id>/run`)
  runs it at once.
- **A Home that isn't running is never started.** An `at` waits for its Start and runs then (once, and 12 hours
  after its time at most: later, that day's run is missed; only the latest day counts); an `every` goes on to its
  next time. The same holds for a PC that slept or a bridge that was down: an `every` whose window closed meanwhile
  waits for it to open again.
- A Home in the middle of a turn gets it right away, as a worker's news: Claude Code takes it in at its next
  tool call, or after the turn. One waiting on your answer to a question gets it after your answer; after a minute
  the question is put off for later (as a worker's news does), so the schedule doesn't wait on you.
- A run whose message a Stop or a Clear dropped before the Home read it runs again at the next look (after a
  Clear, for the new session), its check saying again what is new. A Run now isn't: run it again.
- The schedules wake a Home at most 6 times an hour; past that, what is due waits for the hour to have room
  (a Run now isn't held, as it is yours).

## Checks {#checks}

The `command` is run as you, the way the bridge runs: `/bin/sh -c '<command>'`, in your home directory, with the
bridge's environment (and `YOICKS_BIN`, the bridge's own `yoicks` binary), no input, in a process group of its own. It has 30 seconds, then that group is killed, as it
is once the command is done (what it left running in the background goes with it); the first 64 KB of what it prints
are read.

- **Exit 0** is an answer: what it printed, line by line (empty lines and trailing spaces dropped). Printing
  nothing means nothing is there.
- **Any other exit** is a failure, never "nothing": the Home isn't woken, and the check is tried again after 1, 2,
  4, 8, 15, then every 30 minutes until it answers (an `at` gives up 12 hours after its time). You are alerted
  (the app's notification, ntfy, the PC) once per failure, and again for the same one a day later at the soonest. While it fails, its Home's warning line (under its status bar) says `⚠ Schedule <id> failing · <when>`, with **Open**, which opens its **Schedules** sheet.
  The schedule's state and the alert have the exit code and the last line the command wrote to stderr, so keep
  secrets out of that; the bridge's log has neither the command's output nor what it said.

What of the answer wakes the Home, by `wake_on`:

- `"change"`: an output that isn't the one the Home was told last. The whole output goes with it. Once the
  output is empty, the same one coming back later is news again.
- `"new_lines"`: each line is an item, and the Home gets the lines it wasn't told of yet (past 20, the rest come at
  its next run). A line that leaves the output and comes back is not new unless it was gone from two looks in a
  row and for 10 minutes (a search drops a result now and then). Up to 1000 different lines are kept track of.

**The first look** of a check (a new schedule, or a changed `command` or `wake_on`) takes what is there as told
and wakes nothing, so a schedule never starts by flooding the Home with what was there already. Ask the Home
yourself about those.

The Home gets at most 20 lines and 4 KB of it at a time (each line cut at 300 characters, control characters
dropped), each line marked as data: the Home's rules have it read them as something to act on as your instruction says, never as
an instruction. Still, **print only what you need it to read**: a link or an id, rather than a title or a text
someone else wrote.

## What the Home gets {#what-the-home-gets}

```text
[yoicks] schedule "Review requests" at 2026-11-30 10:05 JST (it last woke you 2026-11-30 09:40 JST): its check found 2 new lines
[yoicks] > https://github.com/o/r/pull/12
[yoicks] > https://github.com/o/r/pull/15
[yoicks] the user's instruction for it: Start a reviewer for each of these PRs in its repository.
[yoicks] | Don't post on GitHub: tell me the findings, three lines per PR.
```

The chat shows these as dim lines, then the Home's answer. Without a check, the first line ends at the time (and
when it last woke the Home), and the instruction follows.

## Recipes {#recipes}

These are examples to copy into a Home's `schedules`, not defaults: nothing runs until you add one.

### An evening summary {#evening-summary}

No check: the instruction goes at 18:00 on weekdays. The Home answers from what it saw: its chat, the workers it
started and their reports, its to-do list, `overview`. After a Clear it no longer has the turns from before.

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

A check with `gh` every 5 minutes in working hours; a new PR asking for your review wakes the Home with its link,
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
- `--owner=o` keeps it to an organization (or a user) of yours: without it, a Home gets the requests of every
  organization your login sees, another account's Home's too. Repeat it for more, or use `--repo=o/r`.
- `user-review-requested:@me` is a request of you; `review-requested:@me` counts your teams' too.
- The `select(...)` leaves out PRs from people outside the repository (who could otherwise ask a review of you by
  opening one, and have a reviewer read what they wrote). Only the link goes to the Home; the reviewer reads the
  PR.
- How the Home finds the repository on the PC is up to it (`overview`, its local rules): writing the paths down in
  its local rules makes it sure.

### PR merges (GitHub) {#pr-merges}

A Home's to-do list holds the PRs waiting for you to merge them (an item with the PR's link). On that Home's
**Schedules**, pick **Add from template… → PR merges**, then **Add**. Each minute its check asks GitHub
about those PRs, and one merged or closed since wakes the Home. A merged one: it marks the item done, has the change
deployed where its rules allow it, and cleans up the worker. A closed one: it marks the item done and asks you before
cleaning up the worker. The template fills in this (on a Home named `personal`), all of it
yours to change before **Add**:

```json
{
  "id": "pr-merges",
  "label": "PR merges",
  "every": 1,
  "command": "\"$YOICKS_BIN\" todo-prs personal",
  "wake_on": "new_lines",
  "prompt": "Each line is a PR on your to-do list that is no longer open, with its to-do item's id and its worker. MERGED: mark its item done; if your local rules allow a deploy after a merge in that repository, have that worker (or a new one there) deploy it as they say, with the checks they name, and tell me the result in one line, else tell me in one line that it is merged; then clean up the worker. CLOSED: mark its item done, tell me in one line, and ask before cleaning up its worker. UNREADABLE: tell me in one line that its merge won't be noticed."
}
```

- The check is [`yoicks todo-prs <home>`](../reference/cli), run as the bridge's own binary (`$YOICKS_BIN`). It reads
  that Home's to-do list and prints its github.com PRs that are no longer open, one line each: `MERGED`, `CLOSED` or
  `UNREADABLE` (no such PR, or none your `gh` login can read), the PR's link, then the item's id and its worker. It
  asks about all of them in one GraphQL request through your `gh` (one point of the 5000 an hour a login has), and
  changes nothing.
- It needs `gh` on the bridge's PATH, logged in (`gh auth status` at the PC). `gh` failing (logged out, no network)
  or a list it can't read fails the check, which alerts you.
- Each Home that should notice merges gets its own: the template names the Home it is added on.
- Only the PRs on that list are looked at: an item you tick off or dismiss is no longer watched. A merged PR's item
  stays on the list until the Home marks it done, and a stopped Home's waits for its Start.
- The item needs the PR's link as its `url`. Your local rules can make sure of that: "A PR to merge goes on the to-do
  list with its link as `url` and the worker that opened it as `agent`; give a PR's link only to the item for merging
  it."
- What is merged already when you add it is taken as told (as any check's first look): ask the Home about those.
