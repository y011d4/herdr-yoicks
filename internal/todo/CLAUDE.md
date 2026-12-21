# internal/todo

A Desk's to-do list for the user (`Store`) and its github.com PRs' states (`prs.go`, also `yoicks todo-status`'s), over
model, fsx and activity. The orchestrator reaches it through its `todo` MCP tool (internal/app's `headless_tools.go`),
the user through the to-do routes (internal/app's `todos.go`):

- The `todo` tool, its Desk's to-do list for the user
  (one list per orchestrator in its Desk's `state/todos.json`, kept across Stop, Clear and restarts; an item
  `{id, text, agent, url (http(s) only), due, createdAt, note, topic, source}` (`note`: why it is there, a line or two, `add`'s
  and `edit`'s; `topic`: the slug of the topic of the work it belongs to, `model.TopicSlug`, a topic line's, `add`'s and `edit`'s; `source`: the tool_use id of the call that added it, its `_meta`'s, `todo.Change.Source`), sent as state `orchestrators[].todos`; the user ticks one off with
  `DELETE /api/orchestrators/:name/todos/:id`, which wakes a running Desk with `[yoicks] to-do done by the user: <text> (<agent>,
  <url>)`, or dismisses it (`?dismiss=1`: undone, not needed; `[yoicks] to-do dismissed by the user: …`, after which rules.md has it
  take no next step, take no PR's dismissal for its merge, and not add the item again unless asked), or snoozes it (`PATCH {due}`: a later due, its reminder re-armed; no
  wake-up, as there is nothing for it to do, and the list it reads shows the due) (`tickedOff`: coalesced as a worker's wake-ups; a stopped Desk is never told, its next start neither: the user knows, and
  the list shows it), unlike the orchestrator's own done; an item come due is checked first, once per due, from the bridge's
  minute tick (`TakeDue` marks it `checking` until `todo.CheckWait`, 5 min, in todos.json; internal/app's `checkDue`): a
  github.com PR's is looked up as `todo-status` does (`s.prStates`, gh), merged or closed taken off unreminded and the Desk
  told (`[yoicks] to-do taken off, its PR was merged|closed unmerged: …`); the rest wake a running Desk with `[yoicks]
  to-do due: <text> (id <id>, <agent>, <url>)`, whose `todo` `edit` (`{id, text?, due?}`: the id alone confirms it, a
  later due puts it off, unreminded) has the user reminded of it as it then reads, and whose done of it reminds of
  nothing; a check that runs out has the user reminded of it as it is, never twice, and a Desk that can't be woken
  (stopped, `takesWakes`) checks nothing: its items are reminded as they are at once (`Remind`), none taken off
  unseen. The reminders go in one `orchestrator_alert` of kind `todo` per Desk and call (the phone tags
  notifications by Desk), ntfy and `notification.show` (internal/app's `todoAlert`, the store's `OnRemind`); blocked workers and the Desk's question are not
  items: the web shows those from the State (a schedule from the To-do watch template looks at the lists' PRs,
  `yoicks todo-status`).
