# scripts

The plugin manifest and the scripts that build, release and deploy it. The setup for humans, releasing, the Claude
Code canary (`claude-canary.sh`) and the check of a Claude Code version on a fake API (`claude-matrix.sh <version>`; its
tests: internal/app/CLAUDE.md, Tests; CI's `claude-matrix.yml` on the last 10) are the docs' Development page
(`site/docs/en/development.md`). Each script's header says what it does and takes: `plugin-build.sh`, `release.sh`,
`redeploy.sh`, `claude-versions.sh` (the matrix's `weigh` of the supported list, the bot's `pr` that changes it and the
`issue` that says what no PR does; its test `claude_versions_test.go`, on a fake gh and a bare repository on disk).

## herdr-plugin.toml

- `[[startup]]` runs `./bin/yoicks start` at each herdr server start, so a reboot needs no start by hand: `start` does
  nothing while a bridge runs, nor at all under the hook with config.json's `"autostart": false` (internal/cli's
  start's only read of it). When herdr runs it (0.9.5's `run_plugin_startup_hooks`): once the session is restored and
  the socket is up, again at a live handoff, never at a client attach, config reload, link or enable; async, cwd the
  plugin root, the action's env with `HERDR_PLUGIN_EVENT=startup`, output in `herdr plugin log list`; the server
  re-reads a linked manifest when it starts.
- `[[build]]` (`plugin-build.sh release`: the release binary of the manifest's `version`, checked against the committed
  `release/checksums.txt`, never a fallback to a source build) runs on `herdr plugin install`/`update` only, never for a
  linked plugin (not on link, relink, update, enable or a herdr restart; checked on 0.9.5). A linked checkout is built
  by hand, from source (`plugin-build.sh`), so the linked main is always main's latest, whatever release exists.

## Deploying: redeploy.sh

The steps, the refusals and what to report are the root's Deploying; `redeploy.sh`'s header and comments have each
step's how and why (the CI gate, the build in the lock's worktree, the Desks free on two looks in a row, the old binary
put back). What they don't say:

- The gate is CI, not a local e2e run, so a deployer needs no check of its own: each push to main runs all of ci.yml,
  e2e's Tier 1 included, so the run of main's head checks the merged PRs together. It waits for that run instead of
  deploying past it: the run takes about 3 minutes, and a bad deploy is a restart the phone feels and a rollback by
  hand.
- `.claude/settings.json` allows exactly `sh scripts/redeploy.sh main` (auto mode too, once the folder is trusted); a
  rollback and `--force` still ask: a wildcard would let any commit, an unmerged one included, reach production.
- A Desk needs nothing: the restart resumes it, reading the CLAUDE.md and rules.md of its start (internal/app/CLAUDE.md,
  Restarts).
