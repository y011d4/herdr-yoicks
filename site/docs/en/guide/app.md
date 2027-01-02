# Agents and panes

## An agent's row and menu {#menu}

Agents are started by the orchestrators, not by hand. Each Desk lists its own Claude account's agents
([The Desk](./desk#layout)), and on a PC the sidebar's **Other** lists the agents no Desk's account has.

- **A row** has the agent's name, under it its purpose (when its orchestrator gave one), then one dim line: its
  location, its git branch and its kind (a Claude agent's model once it has replied). Its status is live (idle /
  working / **blocked** / done), blocked first; a done agent you open on the phone reads as idle there (herdr's own
  state is left as is).
- **On a phone a tap on a row opens the agent** in the app. Its actions are a **press and hold** away (half a second, without
  moving): a sheet from the bottom with **Open**, **Stop agent…** and those below, as on a to-do item. With a keyboard, Enter on a row opens the agent,
  and Tab goes on from it to a button, **Actions for …**, which opens the sheet; a screen reader finds that button after each row. A browser window narrower
  than 1024px does the same; with a mouse, the row's **⋯** opens the sheet too.
- **On a PC a click anywhere on a row** (but on its **Ask** or **↗**, which do their own) opens its menu, as on a to-do item:
  **Open in herdr** first (herdr on the PC switches to that agent's workspace, tab and pane), **Show here**
  (the browser instead), and **Stop agent…**.
- On a running Desk's rows, **Ask the orchestrator** quotes the agent (its
  name, purpose, pane and status) in the Desk's composer, to ask about it, "is it still needed?" say.
- **Every action in a menu has an icon**, the same one in every menu (an agent's, a to-do item's, a page's, a message's, a Desk's ⋮):
  a speech bubble asks the orchestrator, ■ stops, a pencil renames or edits. What stops an agent or a Desk, or deletes, is
  orange. What you pick from a list (a repository, an older version, a time to snooze until) has no icon.
- **Stop agent…** is the only way to stop an agent from its row. It doesn't stop it at once: the row turns into a question
  (**Stop flaky-test?** for an agent of that name) that says what stopping cuts off (a working or waiting agent's turn is
  cut short; one whose turn has ended just goes), with **Stop** and **Keep** (or Escape), which leaves it running.
  Stopping an agent closes its pane, which ends what runs in it; the row goes once the pane has.
- **At rest a row has no button**, in every part of a Desk's column (Waiting on you, its agents, Other). With a mouse, a
  row under the pointer (or focused from the keyboard, then Tab goes on to them) shows its actions at the right end of
  its first line, where a to-do item's are, in place of its time and status: **Ask the orchestrator** (a speech bubble,
  on a running Desk's rows), **Open in herdr** (↗, on a PC) and **⋯** (its menu). The row's height and its name stay as
  they are. On a wide touch screen, where a tap opens the menu, a press and hold opens the same actions in a sheet. Ask is off while the Desk's own question waits for your answer (the
  composer is the question's then), and a PC's sidebar has none while an agent's drawer covers the composer.
- **A blocked agent's row leads to its question** (the one exception to the above: **Answer…**). In place of its dim
  line it says what the agent waits on: how many questions and their headers (or **Asks for permission**), the first
  question (or the command), and **Answer…**. While the row is on screen the app reads that from the agent's transcript
  (Claude Code's questions), else from its screen (a permission, a Codex agent), as it turns blocked and then every few
  seconds while the page is in view; no other agent's is read. You answer in the question's card in the Desk's chat
  ([A worker waiting on you](./desk#worker-asks)): **Answer…** takes you there (on a phone the drawer of Desks closes
  first), the chat brought to the card, opened and outlined for two seconds (with a mouse, its first answer has the
  focus). Where no card is on show (an agent under Other, a stopped Desk's), it opens the agent instead. Where nothing
  can be read, the row is as any other's: open the agent to answer. Its row's actions have no answers.
- **An open pane's ⋮** renames, clears (fresh session) or stops its agent, and on a PC has **Open in herdr** (a running
  orchestrator's Desk has a **⋮** of its own: [The Desk](./desk#menu)).
- **A click on an agent's name** elsewhere (a notice, a chip, a to-do item) filters the Desk's chat on show to its topic
  ([Topics](./desk#topics)). Else (no topic of it there, or the chat filtered to it already) a PC opens the agent in
  herdr, a phone in the app.
- Where the PC has [crit](#crit), an agent in a git checkout has **Review diff** among its row's actions and in its **⋮**, and while its review runs **Open review** and **Stop review**.

## Pane view gestures {#pane-view-gestures}


- Pane view: colored terminal output fitted to the phone width, pinch zoom,
  scrollback by swiping down, multiline input, and quick keys
  (Enter, ⌫, Esc, Ctrl+C, arrows, y/n, …). On a PC's browser, Enter sends and
  Shift+Enter inserts a newline; on a phone, Enter inserts a newline and Send sends
- **Terminal editing keys** (a PC's, off by default: Settings → **General** → **Terminal editing keys**, on each device):
  in the composer, **Ctrl+W** deletes the word before the cursor, **Ctrl+U** back to the start of the line, **Ctrl+K**
  to its end (at a line's start or end, they delete its line break), **Ctrl+A** and **Ctrl+E** move to the start and
  the end of the line, and **Ctrl+H** deletes the character before the cursor. A word is about what Ctrl+Backspace
  takes: Japanese by its words, not back to the last space. **Ctrl+Z** undoes each. While it is on, Ctrl+A no longer
  selects all. A Chrome-family browser gives Ctrl+W to the page only when Yoicks is opened as an installed app or in
  full screen: in a normal tab it closes the tab, and Firefox never gives it to a page. During an IME conversion the
  keys are the IME's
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

Built in, with no key to turn it off. Once a worker's agent has exited and its shell has been back in
the foreground, with nothing running in it, for 10 minutes, the bridge closes the tab `yoicks agent start` (or the
`agent_start` tool) opened for it (that tab's shell carries `YOICKS_WORKER=1`). It looks once a minute, so an agent
that exited while the bridge was restarting is caught too. It never closes a pane you opened, nor the last pane of a
linked worktree's workspace (a worker started in a new worktree, say): `yoicks worktree remove` closes that with the
worktree. Once that worktree's directory is gone (removed some other way), the pane is closed too.

A worker whose agent exits as the `agent_start` tool sends its first task (a startup prompt of the
agent took the task's Enter, say) isn't closed either. That start fails: the tool's answer says so
and carries the end of the screen the task went into, and the pane stays so you can see what the
agent said.

## Reviewing a diff in crit (optional) {#crit}

When [crit](https://github.com/tomasz-tomczyk/crit) is installed on the PC (`crit` on the bridge's `PATH` when it
starts), an agent whose workspace is a git checkout has **Review diff** among its row's actions and in its ⋮, and a GitHub PR on
a Desk's to-do list has it in its item's menu. It starts crit on the PC and opens crit's own page, through the bridge,
in a tab of its own, so the app stays as it was: comment on lines, then **Finish Review**.

- An agent's review is `crit --no-open` in its checkout: its uncommitted changes and its branch against its base. A
  PR's is the same in the checkout of the PR's branch, when a herdr workspace has it (its worker's worktree; your `gh`
  says which branch; a stacked PR's against its base), so each round shows what was changed there.
  Without one (two stacked PRs worked on in one worktree, say), the bridge makes a worktree of its own next to a
  checkout of the PR's repository that is open in a herdr workspace (none open: the app says so), named
  `<repo>-wt-review-<n>` and locked by git as the bridge's, detached at the branch's latest commit (the local branch's,
  so a worker's commits show before they are pushed, where it has origin's; else origin's: a local branch behind it or
  apart from it is not the PR; a fork's PR's as pushed), and reviews it the same way, against the PR's base. It moves
  that worktree to the branch's latest commit whenever the review's comments change (an agent's replies) and before each
  next round. crit shows the new code from the next round (or when you reload its page: crit redraws a page's code only
  then) and moves the comments with it, by its diff: one on a line that moved follows it, one on a line rewritten in
  place stays on it. The worktree is removed when the review ends. A directory of that name that isn't such a worktree
  of this bridge's (yours, a symlink, another bridge's) is never touched: the review is refused instead. Such a
  review's page has a small bar at its bottom left with the commit it shows (**PR at** `abc1234`). When the branch has a
  later commit than the page shows (one a worker's reply moved the worktree to, or one pushed meanwhile: looked up once a
  minute while the page is open), the bar turns orange and says the page is older than the PR; **Show the latest** moves
  the worktree there and reloads the page.
- While it runs, the agent's row (the to-do item) says **review open**, and its actions have **Open review** (the same
  review, in a new tab) and **Stop review** (it ends, between rounds too; nothing is sent). The bridge also stops a review no page has
  looked at for 15 minutes, and all of them when it stops. A checkout has one review at a time: another agent's in it
  (or another item's of its PR) is refused until that one is stopped; one whose agent or to-do item is gone gives way.
  If crit itself stops (a crash), the bridge starts it again for the review, its comments kept: reload its page.
- **Finish Review** sends the comments still open, each with its file and lines, its id and its replies, as a message to
  the agent the review was started on; a PR's go to the worker its to-do item names while that one runs, else to the
  Desk while it runs; only ever to an agent of the review's Claude account. The comments are never posted to GitHub. The message
  asks the agent to answer each comment in crit (`crit comment --session <its session> --reply-to <id>`), not in its
  chat, and to leave resolving them to you, as crit's own agent loop does. In a checkout on a branch of its own (not
  origin's default branch, nor a detached HEAD), it also asks the agent to commit its fixes before it answers, with the
  commit's hash in its answer, and not to push until your **Approve**: crit's page opens on the branch's commits (its
  **Branch** scope) unless you pick another, so a fix left uncommitted wouldn't show there. Elsewhere crit has no
  Branch scope and opens on **All**, which shows uncommitted changes too. In the bridge's own worktree it asks the agent
  to commit its fixes on the PR's branch, unpushed (a fork's PR's: pushed), before it answers. The review goes on in
  the same tab: crit shows it waiting for the agent, its replies as they come, and once the agent's turn has ended the
  bridge starts crit's next round there (a Desk's: at once, as a worker of it answers), where you reply, resolve, comment again and **Finish
  Review** again. **Approve** (no comment open) ends the review; the agent is told it was approved. In a checkout on a
  branch of its own (not origin's default branch, nor a detached HEAD; in the bridge's worktree, the PR's branch unless it
  is a fork's), that is also the go-ahead to push, without asking you first: the agent commits anything left, runs `git push origin <that branch>` and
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
