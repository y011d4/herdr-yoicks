# Agents and panes

## An agent's row and menu {#menu}

Agents are started by the orchestrators, not by hand. Each Home lists its own Claude account's agents
([The Home](./home#layout)), and on a PC the rail's **Other** lists the agents no Home's account has.

- **A row** has the agent's name, under it its purpose (when its orchestrator gave one), then one dim line: its
  location, its git branch and its kind (a Claude agent's model once it has replied). Its status is live (idle /
  working / **blocked** / done), blocked first; a done agent you open on the phone reads as idle there (herdr's own
  state is left as is).
- **A tap or a click anywhere on a row** opens its menu, as on a to-do item: **Open** (the agent in the app), on a PC's
  browser **Open in herdr** first (herdr on the PC switches to that agent's workspace, tab and pane) and **Show here**
  (the browser instead), and **Stop agent…**; on a running Home's rows, **Ask the orchestrator** quotes the agent (its
  name, purpose, pane and status) in the Home's composer, to ask about it, "is it still needed?" say. Stopping an agent
  closes its pane, which ends what runs in it.
- **An open pane's ⋮** renames, clears (fresh session) or stops its agent, and on a PC has **Open in herdr** (a running
  orchestrator's Home has a **⋮** of its own: [The Home](./home#menu)).
- **On a PC** a click on an agent's name elsewhere (a notice, a chip) opens it in herdr.
- Where the PC has [crit](#crit), an agent in a git checkout has **Review diff** in its row's menu and its **⋮**.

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
a Home's to-do list has it in its item's menu. It starts crit on the PC and shows crit's own page in the app, through
the bridge: comment on lines, then **Finish Review**.

- An agent's review is `crit --no-open` in its checkout: its uncommitted changes and its branch against its base. A
  PR's is `crit --pr <n>` in a checkout of the PR's repository that is open in a herdr workspace (none open: the app
  says so); crit fetches the PR's commits there with your `gh` and changes nothing in the working tree.
- Where the review goes: an agent that runs `crit` itself in that checkout, waiting for a review, gets it; otherwise
  crit's page shows the prompt with the comments, to copy and send to the agent.
- Asking again while it runs comes back to the same review. Closing the sheet leaves it running: the bridge stops a
  review no page has looked at for 15 minutes, a finished one at once, and all of them when the bridge stops.
- A review runs under the Claude account of the agent (a PR's: of its Home), and is refused in a directory whose
  direnv sets another one.
- crit's page is only ever reached through the bridge (see [Security model](../reference/security)). crit's sharing
  (`crit share`, its cloud), its sign-in and its update check are off.
