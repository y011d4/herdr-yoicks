# Agents and panes

## An agent's menu {#menu}

- Dashboard of all agents across all workspaces with live status
  (idle / working / **blocked** / done), blocked agents sorted to the top;
  a done agent you open on the phone reads as idle there (herdr's own state is left as is);
  each card shows its git branch
- Rename, clear, and stop agents from the phone: each pane's **⋮** menu renames, clears
  (fresh session), or stops it (a running orchestrator's Home has **Compact…**, **Clear (fresh session)…** and **Stop…** in the **⋮** on its status bar, on a PC in its top bar). A tap or a click anywhere on an agent's row
  opens its menu, as on a to-do item: **Open** (the agent in the app), on a PC's browser **Open in herdr** first (herdr on the
  PC switches to that agent's workspace, tab and pane) and **Show here** (the browser instead), and **Stop agent…**; on a
  running Home's rows, **Ask the orchestrator** quotes the agent (its name, purpose, pane and status) in the Home's composer,
  to ask about it, "is it still needed?" say. On a PC a click on an agent's name elsewhere (a notice, a chip) opens it in
  herdr, and an open pane's **⋮** has **Open in herdr**. Stopping an agent closes its pane, which ends what runs in it. Agents are started by the orchestrators, not by hand.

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
