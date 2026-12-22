# internal/gitx

git, over model alone: `worktree.go`, the git context herdr omits (the branch above all), resolved from a workspace's
path with `git rev-parse` into a TTL cache (`Refresh`; `Enrich` only reads it, so model's state.go stays pure and a
snapshot never waits on git; internal/app's `withWorktrees`, serve.go, gives both to the herdr client), and a new
worktree's place (`PlaceWorktree`: `<repo>-wt-<branch>` beside the repo, so a parent dir's `.envrc` covers it);
`git.go`, `Run` (cut short with a SIGTERM, on which git removes its locks), `Top`, `OriginDefault` and `NewerRef`, the
review's.

- Trap (verified live): herdr's workspace `worktree` object (`repo_key`, `repo_name`, `repo_root`, `checkout_path`,
  `is_linked_worktree`) comes only on workspaces its worktree flow opened, linked worktrees included, often not on a
  plain checkout, and never has the branch. A tagged one keeps herdr's identity and gets only the branch, from its
  stable `checkout_path` (never the pane's `foreground_cwd`, which an agent's `cd` moves); an untagged one takes git's
  answer for the pane's cwd whole, cleared when that is no longer a repository. `repo_key` is git's
  `--git-common-dir`, as herdr's.
