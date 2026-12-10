# scripts

The plugin manifest and the scripts that build, release and deploy it. The setup for humans and releasing are the
docs' Development page (`site/docs/en/development.md`), which also has the Claude Code canary (`claude-canary.sh`) and
the check of any Claude Code version on a fake API (`claude-matrix.sh <version>`: internal/app/CLAUDE.md, Tests; CI runs it on the last 10 versions,
`.github/workflows/claude-matrix.yml`), and `claude-versions.sh` (its test: `claude_versions_test.go`, a fake gh and a bare
repository on disk), the matrix's `weigh` of the supported list, the `pr` that changes it (a GitHub App's token: the docs'
Development page) and the `issue` that says what no PR does.

- `herdr-plugin.toml` — actions/panes call `./bin/yoicks`. `[[startup]]` runs the start action's `./bin/yoicks start`
  at each herdr server start (herdr 0.9.5's `run_plugin_startup_hooks`: once the session is restored and the socket is
  up, again at a live handoff, never at a client attach, config reload, link or enable; async, cwd the plugin root, the
  action's env with `HERDR_PLUGIN_EVENT=startup`, output in `herdr plugin log list`; the server re-reads a linked
  manifest when it starts), so a reboot needs no start by hand: `start` does nothing while a bridge runs, and nothing at
  all under the hook with config.json's `"autostart": false` (internal/cli's start's only read of it). `[[build]]` (`scripts/plugin-build.sh release`) runs on
  `herdr plugin install`/`update` only — never for a linked plugin (not on link, relink, update,
  enable or a herdr restart; checked on 0.9.5): it downloads the GitHub release binary of the
  manifest's `version` and checks it against the committed `release/checksums.txt` (no line or a
  mismatch fails; never a fallback to a source build). Without `release`, as run by hand in a
  linked checkout, `plugin-build.sh` builds that checkout from source (so the linked main is
  always main's latest, whatever release exists), with pnpm at `packageManager`'s version (`pnpm-workspace.yaml`: the
  workspace, and `minimumReleaseAge`, the 7-day cooldown), or without pnpm through `npx`, so Node.js alone builds it. `scripts/release.sh <version>` builds the 4 release binaries
  (linux/darwin × amd64/arm64, pinned toolchain, stripped, `-X …/internal/app.Version`) and writes the
  checksums + manifest version; the docs' Development page (`site/docs/en/development.md`, Releasing) has the rest

## Deploying: redeploy.sh

Deploying to the running bridge (the binary of the checkout herdr links, normally main's), in
that checkout, with the PC at hand. The gate is CI, not a local e2e run: each push to main runs
all of ci.yml, e2e's Tier 1 included, so the run of main's head checks the merged PRs together,
and `redeploy.sh main` deploys only a commit whose run passed:

```bash
sh scripts/redeploy.sh main      # fetch, CI's run of origin/main, build, wait for the Desks, stop, fast-forward, start, /healthz
sh scripts/redeploy.sh <commit>  # rolling back: the same, to <commit> (detached), without CI
```

Before stopping anything, `main` waits for CI's run of the very commit it deploys (`gh run watch`)
instead of deploying past it: the run takes about 3 minutes, and a bad deploy is a restart the phone
feels and a rollback by hand. No run yet, a failed one, or a cancelled one (main moved on, so CI
dropped it) refuses: run it again later. Then it builds, the bridge running on: the commit's own
`plugin-build.sh source` (any commit's, a rollback's too) in a worktree of its own inside the lock
(`.git/yoicks-redeploy.lock/build`), so neither the checkout nor `bin/yoicks`, which the stop action
runs, changes before the stop (after it: the switch, then the worktree's binary and `web/dist` moved
in); a failed build stops nothing. Last, with nothing between that and the stop, it waits until no Desk is working, at a question,
compacting or has a wake-up queued (state `headless.queued`: wake-ups go `wakeCoalesce`, 3 s, after
they come, so none queued means none starts before the stop; one that comes after the look is
saved and goes after the restart, and one coming due once the shutdown began waits for it too), free
on two looks in a row (a message written mid-turn starts its turn as that one ends, reading done
meanwhile). After 5 minutes (`REDEPLOY_IDLE_WAIT`) it gives up, stopping nothing; `--force` doesn't
wait (an emergency, the user's call: the allowed command is the plain one). So a deployer needs no
check of its own: run it and report the `BUILD` and `CACHE` it prints, or the Desks it gave up on.

It also refuses (before stopping anything) outside the linked checkout, while another one runs
(`.git/yoicks-redeploy.lock`, its pid inside; one whose pid is gone is taken over), on a dirty tree,
when local main can't fast-forward, and when `herdr-plugin.toml` would change: herdr caches the
linked manifest, so that switch is by hand (it prints the steps: stop, switch, build, `herdr plugin
link`, start). Any failure after the stop puts the old binary back and starts it. It prints the `BUILD`
and `CACHE` that Settings → App version should show on the phone.
`.claude/settings.json` allows exactly `sh scripts/redeploy.sh main` (auto mode too, once
the folder is trusted); a rollback still asks, since a wildcard would let any commit, an unmerged
one included, reach production. A Desk needs nothing: the restart resumes
it, and a resumed session reads the CLAUDE.md and rules.md of its start (checked live on Claude Code 2.1.322).
