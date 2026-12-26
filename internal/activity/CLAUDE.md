# internal/activity

A Desk's activity log, which the app's topics list reads (what moved since the user looked; web/src/topics/CLAUDE.md):
`activity.go`, its Desk's `state/activity.json` with the user's last look (`seen`) and how far they have read its
chat (`read`; web/src/chat/read-line.ts), one of each for every device. The events,
their kinds and fields, the State's `activity` and the routes: `reference/api.md#desk-lists`; internal/app's
`activity.go` has the routes and the server's notes (`buildOf`, `noteBlocked`, `noteEnded`, `noteAnswer`).

- Each event is noted where it happens (`Log.Add`; grep it for the list). Its lock is taken last (nothing is called
  under it), so a note may come from under any other lock, and the State it changes goes out on its own (`OnChange`).
- `Tags` reads each post's topic line and its parent line (or an older thread line) as the web splits posts and reads
  those lines, and `Reports` the posts whose line has a summary (read off the Desk's stream); internal/app's
  `topics.go` reads the whole transcript with `Tags`.
- An event about a worker is kept without a topic: which one the worker was under then is the transcript's to say, so
  `GET …/activity` adds it as it answers (`nameTopics`, `topics.go`). A to-do item's has the item's own (`todo.Event`).
