# How a Home runs

Every Home's orchestrator runs as the bridge's own `claude -p`, never as an agent in a herdr pane, and only on
your Claude subscription: the bridge refuses API-key billing. **Start** on its Home starts it, resuming its
session; then it runs until **Stop**, a bridge restart resumes it, and a crash restarts it (after a fourth within
ten minutes it stays stopped, with a warning, until **Start** again). Its Home is its
chat: messages go out also while it works, ■ on the
"doing now" line interrupts it (and brings the message you just sent back into the composer, to fix and send again), its questions get an answer panel (which can wait: [Questions](#questions)), and its status bar (on a PC its top bar) shows its
usage (`5h · 7d · fable · ctx`; then each per-model weekly limit the account has, by its model's name, as Fable's; a tap on it lists when each limit resets: the time left and the clock time; the limits stay across a bridge restart and a Clear until each resets), the model it runs on (a pick from
Claude Code's `/model` list switches it between turns, or for its next start) and what went wrong (with
**■ Interrupt** or **Clear** where one of them helps).
**Compact…** in its **⋮** (a menu of its conversation, there only while it runs, with **Reload rules** (only while it runs on [`local.md`](./orchestrators#rules) from before the file changed), **Clear (fresh session)…** and **Stop…**; between turns; an optional focus says what the summary should keep) runs Claude Code's `/compact` in
place: the session goes on from the summary, and the "doing now" line says `compacting…`, then `compacted: ctx 64% → 12%`.
From 70% of the context in use, the ctx turns orange and a small orange dot marks the ⋮: a suggestion only (Claude Code compacts by itself near the
limit). The chat marks where a compaction cut the conversation (`[yoicks] compacted`). It
also keeps a to-do list for you (its `todo` tool), under "Needs you" on its Home: what only you can do, such
as a PR to merge, a login or a decision you still owe it, each reminded once when it comes due; a tap on one opens its menu. First the two that close it: **Mark done** ticks it off and tells the Home, which takes up what follows (a stopped Home isn't told), and **Dismiss** drops it undone: the Home is told it isn't needed, so it takes no next step from it and doesn't add it again unless you ask (a PR's item dismissed is no merge, and that PR isn't watched any more). Then **Snooze…** puts it off to later (in 1 hour, in 3 hours, this evening at 18:00, tomorrow at 09:00, or a day and time of your own; each preset shows the day and time it comes to, and before 05:00 "tomorrow morning" is that same morning's 09:00, as it is to someone still up): it waits under Later, out of the Needs you count, until then, and comes back with a reminder (the Home isn't told). Last, on a running Home, **Ask the orchestrator** quotes it (with its id) in the composer, to ask the orchestrator about it. A PR's link shows its repository and number (`herdr-yoicks#250 ↗`), any other link its host. A phone's switcher button
for each Home (and its row in the PC's left rail) counts what waits on you there. On a PC from 1280px wide the Home's panel, beside its chat, lists it in place of the
Home's Needs you (its blocked agents, its question, its to-do list), then its other agents. It has no herdr pane and
no terminal: on the PC, open the same Home in a browser. To be told while the app is closed, set `notify_url` (ntfy).

## Questions {#questions}

When the orchestrator asks you to choose, its Home shows an answer panel above the composer, and its
turn waits there: the composer is locked, and whatever would wake it (a worker that finished, a merged
PR, a to-do item you ticked off) waits behind the question. Answer it, press **Chat about this** to
write about it instead, or leave it for later:

- **Answer later** puts the question off. The orchestrator is told it is deferred (neither answered
  nor refused): it goes on with whatever doesn't depend on the answer, and the composer is free again.
  The question stays above the composer as a line (`⏳ Later: …`) and still counts in Needs you.
- You needn't be there for that. When something wakes the orchestrator and its question has been
  open for a minute or more, the bridge puts the question off for you, the same way: its news never
  stands behind a question you aren't at. Within that first minute the news waits instead, so an
  answer given right away spares the orchestrator a turn that went on without it. If you are at
  the panel just then, it stays open as it is, and your answer still goes through.
- Tap the line to answer whenever you like. The answer goes to the orchestrator as a message of
  yours quoting the question (`> Question: …`, your answer under it), and it acts on it then.
  **Dismiss** drops the question unanswered and tells the orchestrator no answer will come.
- While another question is open, one put off waits as its line: answer the open one (or put it
  off) first.

Several questions asked at once come one at a time, a step for each above them (its short header, ticked once it has
an answer): **Back**, or a tap on a step, returns to an earlier one to change its answer, and no answer is sent
before the last question has its own.

Questions put off stay across Stop and a bridge restart, as the session does; **Clear**, a fresh
session, drops them.

## Checking Claude Code {#checking-claude-code}


A Home relies on parts of Claude Code's `claude -p` stream that aren't
documented: the init's keys, the interrupt, the permission tool, the transcript, the usage
events. The live test checks them against the real `claude`, with haiku, a throwaway directory,
your default account (no `CLAUDE_CONFIG_DIR`) and a fake herdr: one session and one resume, about
six short turns. It prints a `PASS`/`FAIL` line per item and afterwards removes its own
`~/.claude/projects/` entry. It is never built into the binary (the `claudelive` tag); CI only vets
it.

```bash
go test -tags claudelive -count=1 -run TestClaudeLive -v ./internal/bridge
```

`scripts/claude-canary.sh` runs it periodically from the linked checkout and writes the result to
`<state dir>/canary.json`. The bridge reads that file every minute. The
state carries it as `claudeCheck` (Settings → Connection shows it), a failed check is a warning on each Home, the
"not verified" version warning tells the last check's result, and each failed check notifies once
(ntfy, the PC, the app). The script runs the test only when Claude Code's version differs from the last check's
or that check is 24 hours old (`--force` runs it now). An hourly systemd user timer runs it:

```bash
sh scripts/claude-canary.sh install   # writes ~/.config/systemd/user/yoicks-claude-canary.{service,timer}
systemctl --user daemon-reload && systemctl --user enable --now yoicks-claude-canary.timer
```

The script never enables the timer itself. Each check costs one short haiku session (tens of
thousands of tokens, mostly cache), about once a day and once per Claude Code update: small, but
part of your weekly quota. When that quota runs low, stop it with `"canary": false` in
`config.json` or `systemctl --user disable --now yoicks-claude-canary.timer`.
