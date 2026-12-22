# internal/worker

The agents in herdr's panes, over model, account, desk, gitx, question and transcript: `lifecycle.go` (`Start`, `Stop`,
`Rename`, `Clear`, `CreateWorktree`: pure over an injected herdr `rpc`, unit-tested), `deliver.go` (a task delivered:
`PromptTaken`, `TakeUp`), `own.go` (the agent commands confined to one Claude account: `OwnPane`, `StartOwn`,
`RemoveWorktree`), `overview.go` (`Overview`), `exit.go` (`SweepFinished`), `purpose.go` (`PurposeStore`),
`profiles.go` (`PaneProfileStore`) and `suggestions.go` (`GhostFree`). The herdr calls it makes: lifecycle.go's header;
herdr's quirks: internal/herdr's note. The routes are internal/app's `agents.go` and `panes.go`; what the commands do
for a user or a Desk: `reference/cli.md`, `guide/orchestrators.md` (`#what-it-can-reach`, `#codex`,
`#prompt-suggestions`), `guide/app.md#auto-close`.

- **Launch profiles only**: an agent starts from a named `launch_profiles` entry (`POST /api/agents` takes a profile
  name), never a caller's command or argv. The profiles being editable from the app (`PATCH /api/config`), and `cwd`
  passed through, add no privilege: the token already types into any pane, a shell. The web UI starts no agents (Desks
  do); `POST /api/agents` stays for scripts and e2e's Tier 2 setup.
- **One account**: the commands (the CLI's `overview`, `agent …` and `worktree remove`, a Desk's MCP tools) take the
  account and the rpc as arguments (the CLI passes `account.Own()`, a Desk its own) and refuse what isn't of it or can't
  be told (internal/account). They talk to the herdr socket and read the transcripts directly, never the token.
  Once checked, the CLI's `agent get|read|prompt|wait` run herdr's own CLI on the resolved pane id.
- `StartOwn` checks the dir's account before anything is opened and the started agent's after (`WaitForDetected` first:
  `agent.start` answers while the shell is still in the foreground); a new worktree is refused where direnv can't tell
  too (`RemoveWorktree` has only its dir to go by). A `--cwd` must be an existing dir in a git checkout, unless
  `outside-repo` says why (a worker's diff and PR are reviewed in its repository); whatever that says, never in, at or
  above a fenced dir (`fencedIn`, each side as written and as the kernel reaches it), nor a new worktree's repository:
  the default and the caller's Claude config dirs and Codex homes (own.go's `fence`), `desk.Config.Fenced`, plus the
  CLI's `desk.FencedUnder` of its `claude` ancestor's env (`account.CallerEnv`), so a variable set on its command line
  only adds dirs. The refusal never names the dir it hit. herdr is given the dir with its symlinks resolved, as checked.
- Every shell it opens for an agent (tab, workspace, worktree, a Clear's split) gets `launchEnv` (prompt suggestions and
  the session survey off) under the caller's env, and StartOwn's the `YOICKS_WORKER=1` mark. herdr's `worktree.create`
  takes no env, so `envTab` puts a tab with it over the new worktree's first one (opened before the old one closes: the
  workspace never empties); a failure there removes the new worktree. A new worktree goes beside its repository
  (`gitx.PlaceWorktree`).
- **Auto-close** (`exit.go`): a marked pane with no agent and its shell idle in the foreground at every minute's look
  for `CloseAfter` (10 min) is closed. The count is in memory, so an agent that ended while the bridge was down goes
  10 min after its start. Never an unmarked pane, a linked worktree's last pane while its checkout is there (`worktree
  remove` closes it), nor one in internal/app's `leftOpen` (its agent ended as the `agent_start` tool sent its first
  task: a failed start, told with the end of the screen from before the send, `screenTail`).
- **Prompt suggestions**: a text read shows Claude Code's greyed suggestion as typed. `GhostFree` (one more ANSI read of
  the screen's bottom, only where the text has a `❯`; `question.DropPromptGhost` cuts it) cleans what a Desk reads:
  `agent_read`, `overview`'s `screen:`, a failed start's `screenTail`. The CLI's `agent read` is herdr's output as is.
