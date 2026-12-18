# internal/cli

- `internal/cli` (`cmd/yoicks` is its main: `cli.Main`) — plugin entrypoints: serve (the bridge) | run |
  start | stop | status | qr, plus the agent commands, for any agent in a pane (a Desk has the same
  as its MCP tools): `overview` (read-only text summary of the other agents; internal/worker's
  `overview.go`), `agent get|read|prompt|wait|start` and `worktree remove`; and `todo-status <desk>` (`todostatus.go`, over internal/todo's `prs.go`, a
  schedule's check of a Desk's to-do list, so not account-confined: the list is the user's file; its github.com PRs in
  one `gh api graphql` call, the URLs as variables, 1 point for 30). `todo-status` (the To-do watch template's) prints only
  the items that may be out of date (`statusLines`), by id and worker, never the text the Desk may reword:
  `MERGED|CLOSED|UNREADABLE <url>`, `OPEN <url>: <why>` (`todo.PRInfo.NotReady`: draft, changes requested, conflicts, CI
  failing; nothing while unknown or pending), and for an item with a worker and no PR `ENDED` once no agent of that name
  runs under the Desk's account (`runningAgents`: herdr's agent.list, `account.OfPane`, an account it can't tell counting as running; herdr failing fails the check).
  The agent commands' bodies and rules are internal/worker's (its CLAUDE.md).
- `desk-token <desk> <file>` (`cli.go`): a Desk-scoped token for the bridge's API into file, its hash into the Desk's
  state/ (httpapi's `NewDeskToken`, both 0600; the one before stops working; never a file in its own state or data dir,
  `inside`); `<desk> --revoke` removes the hash. It prints where the token went, never the token.
