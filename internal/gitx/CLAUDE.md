# internal/gitx

git, over model alone: `worktree.go`, the git context herdr omits (esp. the branch), resolved from a workspace's path
via `git rev-parse` into a TTL cache (`Refresh`; `Enrich` reads it, so model's state.go stays pure; internal/app's
`withWorktrees`, serve.go, gives both to the herdr client) and a new worktree's place (`PlaceWorktree`); `git.go`, `Run`
(cut short with a SIGTERM, on which git removes its locks), `Top`, `OriginDefault` and `NewerRef`, the review's.

- **A workspace's `worktree` object is only sometimes present.** herdr attaches
  `worktree = { repo_key, repo_name, repo_root, checkout_path, is_linked_worktree }`
  to workspaces it opened via its worktree flow — including linked worktrees — but
  plain checkouts often arrive with no `worktree` field, and it **never carries the
  branch** (verified live: `worktree` has repo_key/paths/is_linked_worktree only). So
  `internal/gitx/worktree.go` resolves git with `git rev-parse` to fill in the branch.
  For a herdr-tagged worktree it resolves the **stable `checkout_path`** (not the pane's
  mutable `foreground_cwd`, which an agent `cd` can move) and layers only the branch onto
  herdr's authoritative identity — so a wandering pane can't repoint or clear the repo; an
  untagged checkout has no herdr identity, so it derives its full worktree info from the
  pane cwd (and clears when that stops resolving). `repo_key` uses git's
  shared `--git-common-dir`, matching herdr's own repoKey.
