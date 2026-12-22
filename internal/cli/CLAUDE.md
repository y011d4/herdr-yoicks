# internal/cli

The subcommands, `cmd/yoicks`'s main (`cli.Main`; the list in cli.go's header, the user's side `reference/cli.md`): the
plugin's entrypoints (serve, the bridge; run, start, stop, status, qr), the agent commands for any agent in a pane, as
a Desk has them as its MCP tools (`overview`, `agent get|read|prompt|wait|start`, `worktree remove`: their bodies and
rules are internal/worker's, its note), and `todo-status <desk>` (`todostatus.go`, over internal/todo's `prs.go`).

- `todo-status` is a schedule's check (the To-do watch template's), so not account-confined: the list is the user's
  file. Its lines (`statusLines`) name an item by id and worker, never by the text the Desk may reword, so a line
  changes only with what it says of the item. Its PRs go in one `gh api graphql` call, the URLs as variables. `ENDED`
  comes only once no agent of that name runs under the Desk's account (`runningAgents`): one whose account can't be
  told counts as running, and herdr failing fails the check.
