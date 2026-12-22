# internal/activity

- A Desk's activity log (internal/app's `activity.go`: what the server notes, and the routes), which the app's topics list reads (what moved since the user looked): its Desk's `state/activity.json`, the newest
  500 within 7 days, with the user's last look (`seen`: one for every device). Noted where each thing happens
  (`activity.Log.Add`: its lock taken last, the State it changes sent on its own): the bridge's start (`deployed` or
  `restarted`, `buildOf`), a watched worker's change (`tell`, with its `[yoicks]` line), another agent of the account gone
  blocked (`noteBlocked`) or ended (`noteEnded`, from `broadcastState`), an answer typed from the app (`noteAnswer`), the
  to-do list's changes, a schedule's runs (those finding nothing, in a row, one event, counted in place: `count`), the Desk's question, its early compaction (`auto_compact`, internal/app's `autoCompact`), and
  its posts' topic summaries (`activity.Reports`, read off its stream: the PRs a worker opened, say; `topic` the post's slug, an older thread line's read too;
  each post's line, a summary or not, is `activity.Tags`, which internal/app's `topics.go` reads the whole transcript with). `GET
  /api/orchestrators/:name/activity` (`?before=<id>`), `POST …/activity/seen {id}`; the State's `orchestrators[].activity`
  is `{last, seen, seenAt}`. The web reads it in `web/src/topics/` (its CLAUDE.md).
