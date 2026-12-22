# internal/account

Whose a process, a pane or a dir is, over model alone; an account it can't tell is refused (fail closed). `account.go`:
an account is a claude process's `CLAUDE_CONFIG_DIR`/projects (`OfPid`, `OfPane`, `OfDir`, `DirenvVar`, `Own`,
`CallerEnv`, `Env`, `PaneCache`: the State's accounts and its panes' models); `codex.go`: the Codex home a worker of the
`codex` kind runs on, one per Claude account (`CodexHomeFor`, `PaneHomes`, `WithCodexHome`). Their comments have the
rules; the user's side: `guide/orchestrators.md` (`#what-it-can-reach`, `#codex`).

- A process's environment is read through a `grep` of the named variables only: no other variable (an `.envrc` may hold
  secrets) is held, logged or returned.
- A pane's account is its foreground process group leader's (the agent); a pane whose shell is in the foreground is
  unknown (the shell's environ predates direnv). A dir's is what `direnv exec` exports there, our own account and direnv
  variables stripped. The caller's is its nearest `claude` ancestor's, so a command-line `CLAUDE_CONFIG_DIR` can't pose
  as another account.
- A pane's account stays its `CLAUDE_CONFIG_DIR`'s whatever agent runs in it (a Codex worker's too). Checked live on
  Codex 0.160/0.172: a missing `CODEX_HOME` dir is an error (never a fall back to `~/.codex`); Codex's app-server
  daemon and herdr's hooks (`herdr integration install codex`) are per Codex home.

## Open follow-ups

- **Not verified live** (watch in production): memory, threads and fds over days; recovery after the machine sleeps;
  the CLI account checks' allow side and `worktree remove` through a real orchestrator. Never run against a real herdr:
  linux/arm64 and macOS. Supporting macOS's account features needs `sysctl` (`kern.procargs2`, via
  `golang.org/x/sys/unix`) in place of `/proc`.
