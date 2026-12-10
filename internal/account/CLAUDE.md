# internal/account

Whose a process, a pane or a dir is, over model alone: `account.go`, an account = a claude process's
`CLAUDE_CONFIG_DIR`/projects (`OfPid`, read from /proc through a `grep` of the named variables only; `OfPane`, the
pane's foreground process group leader's; `OfDir`, what `direnv exec` exports there, our own account/direnv variables
stripped, `DirenvVar`; `Own`, the nearest `claude` ancestor's; `Env`, the env that starts one; `PaneCache`, a pane →
answer cache re-checked each ttl, the State's accounts and its panes' models); an account it can't tell is refused.

- `internal/account/codex.go` — the Codex home (`CODEX_HOME`, default `~/.codex`: Codex's login) a worker of the `codex` kind
  (a launch profile's `argv[0]`) runs on, one per Claude account: the caller's `CODEX_HOME` (a Desk's `env`;
  the CLI: its nearest `claude` ancestor's environ, as `account.Own`), else what direnv exports in the dir
  (`account.CodexHomeFor`, pure). With neither, only the default Claude account starts Codex (on `~/.codex`); any other is
  refused rather than left on that login. Refused too where direnv sets another one, and for a new worktree whose
  direnv doesn't set it (herdr gives a worktree no env). `worker.StartOwn` passes it as the new tab's env and, once the
  agent is up, compares the process's (`account.PaneHomes`: account and Codex home from one `pane.process_info`); a worker
  of another kind gets the caller's in its new tab too, unchecked (for a `codex` it runs itself); Clear
  carries the old agent's over (`account.WithCodexHome`). A pane's account stays its `CLAUDE_CONFIG_DIR`'s, whatever agent
  runs in it. Checked live on Codex 0.160/0.172: a missing `CODEX_HOME` dir is an error (never a fall back to
  `~/.codex`), Codex's app-server daemon and herdr's hooks (`herdr integration install codex`) are per Codex home.

## Open follow-ups

- **Not verified live** (watch in production): memory, threads and fds over days;
  recovery after the machine sleeps; the CLI account checks' allow side and `worktree remove`
  through a real orchestrator; Never run against a real
  herdr: linux/arm64 and macOS. Supporting macOS's account features needs `sysctl`
  (`kern.procargs2`, via `golang.org/x/sys/unix`) in place of `/proc`.
