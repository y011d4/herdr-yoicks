# internal/todo

A Desk's to-do list for the user (`todo.go`: `Store`, one list per Desk in its `state/todos.json`, kept across Stop,
Clear and restarts) and its github.com PRs' states (`prs.go`, also `yoicks todo-status`'s), over model, fsx and
activity. The orchestrator writes it with its `todo` MCP tool (internal/app's `headless_tools.go`); the user ticks off,
dismisses and snoozes through internal/app's `todos.go`. The items and the routes: `reference/api.md#desk-lists`,
`guide/desk.md#todos`; the `[yoicks]` lines: `guide/desk.md#wakes`; what the Desk does with them:
`orchestrator/rules.md`.

- **Who is told**: the user's tick or dismissal wakes a running Desk (`tickedOff`, coalesced as a worker's wake-ups),
  unlike the Desk's own done; a stopped one is never told, nor at its next start (the user knows, and the list shows
  it). A snooze wakes none (the list it reads shows the due). A dismissal is undone and not needed: rules.md has the
  Desk take no next step from it, not take it for a PR's merge, nor add the item again unasked.
- **An item come due is checked before the user is reminded**, once per due (internal/app's `checkDue`, from the
  minute's tick; `TakeDue` marks it `checking` until `CheckWait`, 5 min, in todos.json): a PR's merged or closed is
  taken off unreminded and the Desk told; the rest wake the Desk, whose `edit` (the id alone confirms it; a later due
  puts it off, unreminded) has the user reminded as it then reads, and whose done of it reminds of nothing. A check that
  runs out reminds of it as it is, never twice. A Desk that can't be woken (`takesWakes`) checks nothing: its items are
  reminded at once (`Remind`), none taken off unseen.
- **An item its Desk rewords is as one just added**, so the user sees it: `Apply` gives it a new `createdAt` (the web's order
  and its sound go by it: `todos.ts`'s `splitTodos`, `addedTodos`), its id kept, which open screens and the Desk's lines
  hold. Reworded as it is checked, it takes its due's: the reminder alone tells of it. No other edit moves an item.
- The reminders: one `orchestrator_alert` of kind `todo` per Desk and call (the phone tags notifications by Desk, so a
  second would replace the first), ntfy and `notification.show` (internal/app's `todoAlert`, the store's `OnRemind`).
- Blocked workers and the Desk's question are not items: the web shows those from the State. A schedule from the To-do
  watch template checks the lists' PRs (`yoicks todo-status`, internal/cli's note).
