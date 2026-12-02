# Agents and panes

## An agent's row and menu {#menu}

Agents are started by the orchestrators, not by hand. Each Desk lists its own Claude account's agents
([The Desk](./desk#layout)), and on a PC the sidebar's **Other** lists the agents no Desk's account has.

- **A row** has the agent's name, under it its purpose (when its orchestrator gave one), then one dim line: its
  location, its git branch and its kind (a Claude agent's model once it has replied). Its status is live (idle /
  working / **blocked** / done), blocked first; a done agent you open on the phone reads as idle there (herdr's own
  state is left as is).
- **A tap or a click anywhere on a row** (but on its **Ask** or **↗**, which do their own) opens its menu, as on a to-do item: **Open** (the agent in the app), on a PC's
  browser **Open in herdr** first (herdr on the PC switches to that agent's workspace, tab and pane) and **Show here**
  (the browser instead), and **Stop agent…**; on a running Desk's rows, **Ask the orchestrator** quotes the agent (its
  name, purpose, pane and status) in the Desk's composer, to ask about it, "is it still needed?" say. On a PC, a running
  Desk's rows of agents with a herdr name have **Thread** first, which opens what the Desk's chat says about the agent
  beside it ([Threads](./desk#threads)).
- **Stop agent…** is the only way to stop an agent from its row. It doesn't stop it at once: the row turns into a question
  (**Stop flaky-test?** for an agent of that name) that says what stopping cuts off (a working or waiting agent's turn is
  cut short; one whose turn has ended just goes), with **Stop** and **Keep** (or Escape), which leaves it running.
  Stopping an agent closes its pane, which ends what runs in it; the row goes once the pane has.
- **At rest a row has no button**, in every part of a Desk's column (Waiting on you, its agents, Other). With a mouse, a
  row under the pointer (or focused from the keyboard, then Tab goes on to them) shows its actions at the right end of
  its first line, where a to-do item's are, in place of its time and status: **Thread** (a square with a pane at its
  right, on a PC, a running Desk's rows), **Ask the orchestrator** (a speech bubble, on a running Desk's rows), **Open
  in herdr** (↗, on a PC) and **⋯** (its menu). The row's height and its name stay as
  they are. On a touch screen, **swipe a row left** for **Ask** (on a running Desk's rows) and **More**, or **press and
  hold** it (half a second, without moving), for its menu's actions in a sheet from the bottom, as on a to-do item. Ask
  is off while the Desk's own question waits for your answer (the composer is the question's then), and a PC's sidebar
  has none while an agent's drawer covers the composer.
- **A blocked agent's row answers in place** (the one exception to the above). While the row is on screen the app reads
  the agent's screen, as it turns blocked and then every 5 seconds while the page is in view (no other agent's screen is
  read); where it finds a menu with its question (Claude Code's questions and permissions), the row shows that question
  and its first two answers as buttons, in place of its dim line, with **⋯**. A tap presses that answer's number in the
  agent's pane, only if the same prompt is still on its screen (else the row shows the new one, with a notice); the row
  then says **You answered …** until the agent moves on. **⋯** opens the row's menu, which then starts with the other
  answers (one that allows something for good, such as "Yes, and don't ask again", is only there) and **Type an
  answer…**, which opens the agent. Where no question can be read off its screen, the row is as any other's: open the
  agent to answer.
  A Desk's chat shows the same question and buttons under the worker's latest `[yoicks] <worker>: … → blocked` notice, so
  you can answer where you read it; its **⋯** has the other answers and **Type an answer…**. Once the worker moves on,
  only the notice stays.
- **An open pane's ⋮** renames, clears (fresh session) or stops its agent, and on a PC has **Open in herdr** (a running
  orchestrator's Desk has a **⋮** of its own: [The Desk](./desk#menu)).
- **On a PC** a click on an agent's name elsewhere (a notice, a chip, a to-do item) opens its thread beside the Desk's
  chat ([Threads](./desk#threads)) where that chat has one, else opens it in herdr.
- Where the PC has [crit](#crit), an agent in a git checkout has **Review diff** in its row's menu and its **⋮**, and while its review runs **Open review** and **Stop review**.

## Pane view gestures {#pane-view-gestures}


- Pane view: colored terminal output fitted to the phone width, pinch zoom,
  scrollback by swiping down, multiline input, and quick keys
  (Enter, ⌫, Esc, Ctrl+C, arrows, y/n, …). On a PC's browser, Enter sends and
  Shift+Enter inserts a newline; on a phone, Enter inserts a newline and Send sends
- **Pinch** zooms the terminal font (4–24px); **double-tap** returns to
  fit-to-width at the bottom. One finger pans.
- **Swipe down** scrolls into the pane's history — older output sits above the
  current screen, so dragging down reveals it (swipe up returns toward the
  latest output). For panes with terminal scrollback this is instant and local
  (the last 1000 lines are preloaded).
- Full-screen apps that keep no scrollback (e.g. Claude Code with
  `"tui": "fullscreen"`) scroll **their own** view instead: swipes are
  forwarded to the app as mouse-wheel events, with fling momentum. Expect a
  short delay per step — the app repaints remotely.
- While you read history, live updates pause; returning to the bottom (or
  double-tapping) resumes them.
Tip: Claude Code's `"tui": "fullscreen"` setting is what prevents scrollback
from accumulating. Remove it (default renderer) and restarted sessions build
terminal scrollback, giving you the smooth local scrolling path everywhere.

## Closing finished panes {#auto-close}

Built in, with no key to turn it off. Once a worker's agent exits and its shell is back in the
foreground, the bridge closes the tab `yoicks agent start` (or the `agent_start` tool) opened for it
(that tab's shell carries `YOICKS_WORKER=1`). It never closes a pane you opened. A worker started in a new worktree isn't closed this way either (herdr gives a new
worktree no environment, so its shell has no mark), nor is the last pane of a linked worktree's
workspace: `yoicks worktree remove` closes those with the worktree.

A worker whose agent exits as the `agent_start` tool sends its first task (a startup prompt of the
agent took the task's Enter, say) isn't closed either. That start fails: the tool's answer says so
and carries the end of the screen the task went into, and the pane stays so you can see what the
agent said.

## Reviewing a diff in crit (optional) {#crit}

When [crit](https://github.com/tomasz-tomczyk/crit) is installed on the PC (`crit` on the bridge's `PATH` when it
starts), an agent whose workspace is a git checkout has **Review diff** in its row's menu and its ⋮, and a GitHub PR on
a Desk's to-do list has it in its item's menu. It starts crit on the PC and opens crit's own page, through the bridge,
in a tab of its own, so the app stays as it was: comment on lines, then **Finish Review**.

- An agent's review is `crit --no-open` in its checkout: its uncommitted changes and its branch against its base. A
  PR's is the same in the checkout of the PR's branch, when a herdr workspace has it (its worker's worktree; your `gh`
  says which branch; a stacked PR's against its base), so each round shows what was changed there.
  Without one, it is `crit --pr <n>`
  in a checkout of the PR's repository that is open in a herdr workspace (none open: the app says so): crit fetches the
  PR's commits there with your `gh` and changes nothing in the working tree, and every round shows the PR as fetched
  then (crit doesn't fetch it again: a review started anew shows what was pushed since).
- While it runs, the agent's row (the to-do item) says **review open**, and its menu has **Open review** (the same
  review, in a new tab) and **Stop review** (it ends, between rounds too; nothing is sent). The bridge also stops a review no page has
  looked at for 15 minutes, and all of them when it stops. A checkout has one review at a time: another agent's in it
  (or another item's of its PR) is refused until that one is stopped; one whose agent or to-do item is gone gives way.
- **Finish Review** sends the comments still open, each with its file and lines, its id and its replies, as a message to
  the agent the review was started on; a PR's go to the worker its to-do item names while that one runs, else to the
  Desk while it runs; only ever to an agent of the review's Claude account. The comments are never posted to GitHub. The message
  asks the agent to answer each comment in crit (`crit comment --session <its session> --reply-to <id>`), not in its
  chat, and to leave resolving them to you, as crit's own agent loop does. In a checkout on a branch of its own (not
  origin's default branch, nor a detached HEAD), it also asks the agent to commit its fixes before it answers, with the
  commit's hash in its answer, and not to push until your **Approve**: crit's page opens on the branch's commits (its
  **Branch** scope) unless you pick another, so a fix left uncommitted wouldn't show there. Elsewhere crit has no
  Branch scope and opens on **All**, which shows uncommitted changes too. The review goes on in the same tab: crit shows
  it waiting for the agent, its replies as they come, and once the agent's turn has ended the bridge starts crit's next
  round there (a Desk's: at once, as a worker of it answers), where you reply, resolve, comment again and **Finish
  Review** again. **Approve** (no comment open) ends the review; the agent is told it was approved. In a checkout on a
  branch of its own (not origin's default branch, nor a detached HEAD; not a `crit --pr` review), that is also the
  go-ahead to push, without asking you first: the agent commits anything left, runs `git push origin <that branch>` and
  tells you the hash it pushed. It is told not to merge, force-push, or push any other branch or remote.
- If no one can take a round's comments (the agent has gone, the Desk is stopped or waiting on a question), they stay
  on the Desk (the first one, for an agent no Desk has), under its status bar, to **Copy**, **Show** or **Dismiss**,
  and the next round starts at once. An agent that runs `crit` itself in that checkout, waiting for a review, gets it
  from crit instead.
- A tab can't carry the app's sign-in, and one an installed app opens may be in the browser, with cookies of its own:
  the link it opens is good once, for two minutes, and trades itself for a cookie of that review's alone.
- A review runs under the Claude account of the agent (a PR's: of its Desk), and is refused in a directory whose
  direnv sets another one.
- crit's page is only ever reached through the bridge (see [Security model](../reference/security)). crit's sharing
  (`crit share`, its cloud), its sign-in and its update check are off.
