# internal/worker

The agents in herdr's panes, over model, account, desk, gitx, question and transcript: `lifecycle.go` (`Start`, `Stop`,
`Rename`, `Clear`, `CreateWorktree`), `deliver.go` (a task delivered: `PromptTaken`, `TakeUp`), `own.go` (the agent
commands confined to one Claude account: `OwnPane`, `StartOwn`, `RemoveWorktree`), `overview.go` (`Overview`),
`exit.go` (`SweepFinished`), `purpose.go` (`PurposeStore`), `profiles.go` (`PaneProfileStore`) and `suggestions.go`
(`GhostFree`).

- `lifecycle.go` — pure start/stop/rename/clear/create-worktree orchestration over an
  injected herdr `rpc` (unit-tested, I/O-free). Uses herdr's own
  `tab.create`/`pane.split`/`agent.start`/`agent.prompt`/`pane.close`/`agent.rename`/`agent.get`/`worktree.create`/
  `layout.apply`;
  agents launch only from a
  named `launch_profiles` entry (never a caller-supplied command; the profiles are config.json's, which Settings edits
  too). internal/app's agents.go and panes.go wire the routes
  (`POST /api/agents`, `DELETE /api/panes/:id`, `POST /api/panes/:id/rename`, `POST /api/agents/:target/clear`).
  The web UI starts no agents (orchestrators do); `POST /api/agents` stays for scripts and e2e's
  Tier 2 setup. Every new worktree (API, `yoicks agent start --worktree`) goes
  next to its repo as `<repo>-wt-<branch>` (`gitx.PlaceWorktree`), so a
  parent-dir `.envrc` (e.g. the Claude account per org dir) covers it; herdr's own default dir wouldn't.
  Every shell it opens for an agent (tab, workspace, worktree, a Clear's split) gets `launchEnv`: Claude Code's prompt
  suggestions (suggestions.go), its session survey (`CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY=1`) and its auto memory
  (`autoMemoryVar`, `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1`; CLAUDE.md still loads; workers only: a Desk's
  `headlessEnv` leaves it, as the switch also stops the memory it loads) off, under the caller's env. herdr's `worktree.create` takes no env, so `Start` puts a tab over the new worktree's first one with
  `layout.apply` (`envTab`: one pane at the checkout, with the env; herdr opens it before it closes the old tab, so the
  workspace never empties) and starts the agent there; a failure there removes the new worktree.
- `suggestions.go` — Claude Code's prompt suggestions: a greyed next prompt in an empty input line, which a text
  read shows as typed. `launchEnv` (lifecycle.go) puts `CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION=false`
  (`promptSuggestionVar`: Claude Code's own variable, over its `promptSuggestionEnabled` setting) under the caller's
  env.
  `question.DropPromptGhost` takes one out of a screen read: the dim run ending its input line (the last `❯` line
  right under a `──` rule), found in an ANSI read of the screen's bottom; the last line of the text read equal to that
  line, under a rule too, loses it (a past message with the same words stays), all else stays.
  `GhostFree` makes that one `ghostReadLines` (20) ANSI read, only where the text has a `❯`, for what
  an orchestrator reads of a screen: `agent_read`, `overview`'s `screen:`, a failed start's `screenTail`. The CLI's
  `agent read` is herdr's output as is.
- The agent commands (the CLI's `overview`, `agent …` and `worktree remove`, and the same as a Desk's MCP tools):
  `agent start` gives the new tab (or worktree) the caller's account as env (`account.Env`), so workers need no direnv;
  it refuses only where direnv positively reports another account (a new worktree also where direnv can't tell:
  `RemoveWorktree` has only its dir to go by), and a `--cwd` outside a git checkout (`gitx.Top`)
  unless `--outside-repo <why>` says why (the `agent_start` tool's `outside_repo`): a worker's work is in a repository,
  where its diff and its PR are reviewed (crit), never a folder above repositories. The `--cwd` must be an existing
  dir (herdr's shell opens in `$HOME` for one that isn't), and herdr is given it with its symlinks resolved, as it was
  checked (a path read per process, `/proc/self/…`, would resolve elsewhere in herdr). Whatever `outside-repo` says, it
  refuses a dir in, at or above a fenced one (`fencedIn`: each side as written and as the kernel reaches it,
  `realForms`), and for a new worktree its repository (`gitx.Top`; the checkout goes beside it): the caller's
  config dir, the default `~/.claude`, the caller's and the default Codex home, and what the caller passes, which is
  `desk.Config.Fenced` (every Desk's `CLAUDE_CONFIG_DIR` and `CODEX_HOME`, the running config's and the disk's, and
  the plugin's config, state and data dirs; the CLI adds `desk.FencedUnder` of its `claude` ancestor's environment,
  `account.CallerEnv`, so a variable set on its command line only adds dirs); the refusal never names the dir it hit. It also marks that shell
  `YOICKS_WORKER=1`: once a marked pane has had no agent and its shell back in the foreground (nothing running in it)
  at every minute's look for `CloseAfter` (10 min), the bridge closes it (`exit.go`'s `SweepFinished`, the minute's
  tick; the count is in memory, so an agent that ended while the bridge was down goes 10 min after the bridge's
  start; never an unmarked pane, nor the only pane of a linked worktree's workspace while its checkout is there, which
  `worktree remove` closes with the worktree, nor one whose agent
  ended as the `agent_start` tool sent its first task: `leftOpen`, a failed start, told with the end of
  the screen from before the send, `screenTail`). All of them are
  confined to the caller's Claude account (`internal/account`: an account = the agent process's
  `CLAUDE_CONFIG_DIR`/projects, read from /proc of the pane's foreground process group leader; the
  caller's = its nearest `claude` ancestor's; a dir's = `direnv exec` with our own account/direnv
  vars stripped; unknown = refused). get/read/prompt/wait shell out to the herdr CLI on the resolved
  pane id after the check. Talks to the herdr socket + transcripts directly, never the token.
  The commands' bodies are internal/worker's and take the account (and the rpc) as arguments — `worker.Overview`,
  `worker.OwnPane`, `worker.StartOwn`, `worker.RemoveWorktree` — so an orchestrator's MCP tools use them too;
  the CLI passes `account.Own()` and prints.
  herdr's `agent.start` RPC answers before the agent's process exists (the shell is still in the
  foreground), so `agent start` waits for `agent.get` to report the detected agent before
  checking the started agent's account.
- Starting agents goes through `launch_profiles`: `POST /api/agents` takes a profile *name* → its argv, never a
  caller-supplied command/argv. The profiles themselves can be edited from the app (`PATCH /api/config`): not a new
  privilege, as the bearer token already grants full pane input ≈ a shell (so does `cwd`, passed through).

