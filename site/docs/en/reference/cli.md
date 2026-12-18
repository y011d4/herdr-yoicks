# The `yoicks` commands

## Managing the bridge {#managing-the-bridge}


The plugin exposes three workspace actions, two panes and a startup hook:

| Entrypoint | Kind | What it does |
| --- | --- | --- |
| `[[startup]]` | hook | At each start of the herdr server, run `start` (nothing while a bridge runs; nothing at all with [`"autostart": false`](./config#autostart)) |
| `y011d4.yoicks.start` | action | Start the bridge as a detached daemon |
| `y011d4.yoicks.stop` | action | Stop the running bridge |
| `y011d4.yoicks.status` | action | Report whether it's running, the URL (no token), the versions of the plugin and herdr, and which optional commands it finds |
| `server` | pane | Run the bridge in a visible pane (foreground; the URL is shown here, without the token) |
| `connect` | pane | Show the connect QR / URL as an overlay |

Invoke an action with `herdr plugin action invoke <id>`; open a pane with
`herdr plugin pane open --plugin y011d4.yoicks --entrypoint <id>`. The detached
daemon and the foreground `server` pane are mutually exclusive — start one or the
other, not both.

## Keybinding (optional) {#keybinding}


```toml
# ~/.config/herdr/config.toml
[[keys.command]]
key = "prefix+m"
type = "plugin_action"
command = "y011d4.yoicks.status"
description = "yoicks bridge status"
```

## A Desk-scoped token {#desk-token}

`yoicks desk-token <desk> <file>` writes a new token, limited to that Desk's slice of the bridge's API
([Security](./security#desk-token)), to `file` (mode 0600), and prints only where it went. A token made before for that
Desk stops working. `yoicks desk-token <desk> --revoke` makes none work. Neither needs a restart. A Desk that isn't
there, or a `file` in Yoicks' own state or data directory, exits 1.

## Commands for agents {#agents}

These commands (the plugin's `bin/yoicks`) are for any agent: a Claude Code session in a herdr pane can
run them to drive other agents. None of them touches anything outside the caller's Claude account
(see [Orchestrators](../guide/orchestrators#what-it-can-reach)). An orchestrator has the same as its tools. `todo-status`,
last, is for a schedule's check: it reads a Desk's to-do list, a file of yours.

- `overview` — a read-only text summary of the other agents of this account (location, launch dir,
  status, last request, last reply, current tool call). A screen it shows leaves out Claude Code's greyed
  [prompt suggestion](../guide/orchestrators#prompt-suggestions).
- `agent get|read|prompt|wait <target> [flags]` — `herdr agent …` on that agent, refused for
  another account's. Output and flags are herdr's (`read` shows a greyed prompt suggestion as if typed;
  the `agent_read` tool leaves it out).
- `agent start <name> --cwd <dir> [--profile <launch profile>] [--worktree <branch> [--base <ref>] | --outside-repo <why>]` —
  starts a `launch_profiles` agent with the caller's account, in a new tab of the workspace
  already at `dir` (else a new workspace). `dir` must be an existing directory, and the agent opens where its symbolic
  links lead. `dir` must be in a git checkout, the repository the work is in, so
  its diff and its PR can be reviewed there: a folder above repositories is refused. Work tied to no repository
  (a quick lookup) says why with `--outside-repo` (the `agent_start` tool's `outside_repo`). Whatever it says, it is
  refused in or above a Claude account's config dir, a Codex home or Yoicks' own dirs
  ([What it can reach](../guide/orchestrators#what-it-can-reach)). Those dirs are also looked for where the caller's
  `claude` process's environment puts them, so a variable set on the command line doesn't take one out. It is refused where a
  direnv `.envrc` sets another account. With `--worktree`, it starts in a new worktree of the repo there, created next to the
  repo (`<repo>-wt-<branch>`), its shell with the caller's account as a new tab's. A new worktree is also refused
  where direnv can't tell the directory's account, as `worktree remove` goes by it. The
  started agent's account is checked; a mismatch stops it again. A new worktree is then kept,
  since the agent may already have written to it. A `codex` profile's worker also needs the
  account's Codex home (the caller's `CODEX_HOME`, else the directory's `.envrc`): see
  [Codex workers](../guide/orchestrators#codex). Once the agent has exited (`/exit`, or on its own) and its
  shell has been idle for 10 minutes, the bridge closes the tab it opened for it (marked `YOICKS_WORKER=1` in that
  tab's shell; [Closing finished panes](../guide/app#auto-close)), so
  finished workers leave no idle shells behind; a worktree's tab goes with `worktree remove`. The new tab's
  (or worktree's) shell also gets `CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION=false` and `CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY=1`
  ([why](../guide/orchestrators#prompt-suggestions)).
- `worktree remove <checkout path>` — removes a finished worker's linked worktree and its branch,
  only when no agent is left in it, it has no uncommitted or untracked files, and the branch is
  merged (an ancestor of `origin/HEAD`, or the head of a merged PR per `gh`, for squash merges).
  A worktree left on a detached HEAD (a worker that checked out what it deployed) is removed
  when that commit is in `origin/HEAD`, and the branch its dir is named after
  (`<repo>-wt-<branch>`, and its reflog shows it started on) only when that branch is merged too;
  otherwise the branch is kept, and the answer says so. A shell left in the worktree doesn't
  hold it: herdr closes its workspace.
- `todo-status <desk>` — the items on that Desk's to-do list that may be out of date, one line each, nothing for the
  rest: an item with a github.com PR link as `MERGED|CLOSED|UNREADABLE <url> (to-do <id>, worker <name>)`
  (`UNREADABLE`: no such PR, or none your `gh` login can read), or `OPEN <url>: <why> (to-do <id>, …)` while it can't be
  merged now (`draft`, `changes requested`, `conflicts`, `CI failing`); an item with a worker and no PR link as
  `ENDED (to-do <id>, worker <name>)` once no agent of that name runs under the Desk's Claude account. All the PRs are
  asked of GitHub in one request through your `gh`, the workers of herdr; it changes nothing. A `gh` or herdr failure, a
  list it can't read or a Desk `config.json` doesn't have exits 1. The check of the
  [To-do watch](../guide/schedules#todo-watch) template runs it, a short `#!/bin/sh` script whose comments say this.
