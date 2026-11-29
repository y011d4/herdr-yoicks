# Orchestrators

Orchestrators are Claude Code agents you talk to, which hand the work to other agents and report
back. You list them under `orchestrators` in the [configuration](../reference/config), and
opening the app lands on one's **Home**.

## Its directory {#its-directory}


For each entry of `orchestrators`, the plugin keeps a directory,
`~/.local/share/herdr-yoicks/orchestrators/<name>/` (under `$XDG_DATA_HOME` when set), writing
it when the bridge starts and again each time it starts that orchestrator:

- `CLAUDE.md` — names the orchestrator and imports the two files below.
- `rules.md` — the rules bundled with the plugin ([`orchestrator/rules.md`](https://github.com/y011d4/herdr-yoicks/blob/main/orchestrator/rules.md)):
  how to start workers, follow them, report, and clean up after them.
- `.claude/settings.json` — its permissions (below).
- `local.md` — **yours**: this orchestrator's own rules (which repositories it takes on, the
  language to answer in, a cheaper launch profile for lookups…). Created empty once and never
  overwritten. For your own permissions, use `.claude/settings.local.json`.

It starts in a new herdr workspace at that directory, with its `env`. The plugin then checks that
it came up under the Claude account that `env` sets, and stops it otherwise. No per-directory
tool such as direnv is needed. **Clear** (in the agent menu) restarts it with the same account.

## Codex workers {#codex}

A worker started from a `codex` launch profile (any profile whose `argv[0]` is `codex`) logs in from
its **Codex home**: `CODEX_HOME`, by default `~/.codex`. With one for all, every Home's Codex workers
would share one ChatGPT login, and a work repository's code would go to a personal account. So each
Claude account has its own Codex home, the `CODEX_HOME` set beside its `CLAUDE_CONFIG_DIR`:

- in the Home's `env` (`config.json`; an absolute path, a leading `~` is expanded), which the
  worker's new tab or workspace gets; or
- in the direnv `.envrc` over the directory it starts in. A new worktree gets it only from there,
  as herdr can't hand a worktree an environment.

The Home's own wins, else the directory's. A Codex worker is refused, before anything starts, where:

- the Home isn't on the default Claude account and neither sets a Codex home. Codex would then run
  on `~/.codex`, the default account's login, without anyone having said so. To use that one
  anyway, say so: `"CODEX_HOME": "~/.codex"`. A Home on the default account with none set uses
  `~/.codex`, as before.
- the directory's `.envrc` sets another Codex home than the Home's.
- it would start in a new worktree and the `.envrc` there doesn't set the Home's, or can't be read.

Once it is up, the Codex home its process runs on is checked, as its Claude account is: on another
one it is stopped again (a new worktree is kept). **Clear** keeps the old agent's Codex home. Which
Home lists a Codex worker still goes by its `CLAUDE_CONFIG_DIR`, as for any agent. A worker of
another kind gets the Home's `CODEX_HOME` in its new tab as well, unchecked, so a `codex` it runs
itself (a review tool's, say) is on that login too.

To set one up for an account (`work` is an example):

```sh
mkdir -p ~/.config/codex/work   # Codex refuses a CODEX_HOME that doesn't exist
CODEX_HOME=~/.config/codex/work codex login                      # that account's login
CODEX_HOME=~/.config/codex/work herdr integration install codex  # herdr's status hooks
```

Then name it in the Home's `env` (`"CODEX_HOME": "~/.config/codex/work"`, beside its
`CLAUDE_CONFIG_DIR`; restart the bridge) and in the `.envrc` that sets the account for its
repositories (`export CODEX_HOME=$HOME/.config/codex/work`, then `direnv allow`). A new Codex home
starts without your `~/.codex/config.toml`: copy it over for the same settings.

## What it can reach {#what-it-can-reach}

An orchestrator drives its workers only through `yoicks`, which touches nothing outside
its own Claude account. The account is an agent process's `CLAUDE_CONFIG_DIR` (default
`~/.claude`). Anything whose account differs, or can't be told, is hidden or refused. The commands
are listed in [The `yoicks` commands](../reference/cli).

The `.claude/settings.json` the plugin writes keeps the orchestrator to those commands:
`"defaultMode": "dontAsk"` (anything not allowed is refused without asking), allow only those
commands, and deny the herdr CLI and other accounts' transcripts. `dontAsk` still runs read-only
commands, but already refuses the usual readers (`cat`, `ls`, `grep`, `git -C`…) on paths outside
the orchestrator's directory; as of Claude Code 2.1.322 it lets `tree`, `du`, `fd`/`fdfind` and
`lsof` through, so those are denied too. Existence checks (`test -e`, `realpath`) still answer.
(Claude Code's `blockReadsOutsideWorkingDirectories` is not used: it would also refuse
`yoicks` itself, whose path and `--cwd`/worktree paths lie outside the directory, and no
allow rule lifts it.) Workers themselves are ordinary agents under your own permission prompts;
this boundary is about what each orchestrator, and so each account, sees.

## Headless {#headless}

An orchestrator can also run without a pane, as the bridge's own `claude -p`: see
[Headless orchestrators](./headless).
