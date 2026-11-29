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
- `local.md` — **yours**: this orchestrator's own rules (which repositories it takes on, the
  language to answer in, a cheaper launch profile for lookups…). Created once, with only a comment
  in it, when there is none; after that only you change it, in an editor or [from its Home](#rules).
- `.claude/settings.json` — turns Claude Code's agent view off (`claude agents`, `--bg`, `/background`), so the
  orchestrator can't start background sessions. It holds no permissions (below). `.claude/settings.local.json`
  stays yours.

The bridge runs the orchestrator in that directory as its own `claude -p` ([How a Home runs](./headless)), with
its env ([`env.json`](../reference/config#env-json)). Its Claude account is the `CLAUDE_CONFIG_DIR` that env sets, else the default account; a direnv
`.envrc` over the directory doesn't change it. **Clear** (in its Home's **⋮**) starts it again in a fresh
session, with the same account.

### Editing `local.md` from the Home {#rules}

**Rules** in Settings (⚙) → **Homes**, on that Home (a stopped Home has it too), opens that orchestrator's rules over Settings (Back, ✕ or Escape closes just that sheet): two tabs,
one per file its `CLAUDE.md` loads. **Your rules** is its `local.md`, in an editor with a preview
(**Edit** / **Preview**); **Save** writes the file. **Built-in rules** is the `rules.md` yoicks
ships, as this orchestrator gets it, read only. It reads the built-in rules first, then yours.
Nothing else of the directory can be read or changed there.

- **When it takes effect.** Claude Code reads the rules when the orchestrator starts, a resumed
  session too. A running orchestrator goes on with the ones it read: once what you typed is saved,
  the sheet says so and offers **Reload now** (its **Rules** row says `not read yet`, and its **⋮** has **Reload rules**, the same), which starts it again on the same session (its
  conversation and the workers it follows go on, as after a restart of the bridge). Only between
  turns: while it works or waits on a question the button is off (a reload asked for right as a turn
  ends waits half a second first, for a message that was queued behind that turn). Without a reload, its next Start or
  Clear, or the bridge's next restart, reads them. A `local.md` edited on the PC is told the same
  way, within a minute (in a sheet with nothing unsaved and no question open on which version to keep).
- **Edited in two places.** A save replaces the file only when it still is what the sheet read:
  the bridge looks at it again right before replacing it (an edit by another program in the instant
  between that look and the replacement is the one thing it can't see). When the file changed
  meanwhile (your editor on the PC, another phone), the sheet asks which to keep: yours, or the
  PC's. The PC's is loaded once what you typed is on the clipboard; where the browser can't copy (a
  page over plain HTTP has no clipboard), the sheet says so and keeps your text until you discard
  it yourself.
- **Drafts and backups.** What you type is kept in the browser's storage on the device, where it
  has any, until it is saved: closing the sheet or losing the connection doesn't lose it, and what
  you type while a save is on its way stays too. Each save keeps the version it replaces in the
  [state directory](../reference/built-in-vs-configured#state-dir) (`backups/local-<name>.md/`, the
  newest 20).
- **Limits.** UTF-8 text of at most 64 KB. A `local.md` that is a symbolic link (into your
  dotfiles, say) is neither shown nor saved: the sheet reads that one file and never what a link
  points at. Edit it where it lives; a change to it isn't told either (its next start reads it). A line that imports a file from outside the
  directory (`@~/notes.md`, `@/…`, `@../…`) is not loaded for an orchestrator: Claude Code asks for
  an approval that its `claude -p` can't give, and the sheet says so. Keep secrets out of it: the
  text goes into every turn.

## Codex workers {#codex}

A worker started from a `codex` launch profile (any profile whose `argv[0]` is `codex`) logs in from
its **Codex home**: `CODEX_HOME`, by default `~/.codex`. With one for all, every Home's Codex workers
would share one ChatGPT login, and a work repository's code would go to a personal account. So each
Claude account has its own Codex home, the `CODEX_HOME` set beside its `CLAUDE_CONFIG_DIR`:

- in the Home's env ([`env.json`](../reference/config#env-json); an absolute path, a leading `~` is expanded), which the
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

## Its env and its workers {#home-env}

A worker a Home starts with `agent_start` gets the Home's env ([`env.json`](../reference/config#env-json)) in its new tab
or workspace, under what yoicks sets itself (its account's `CLAUDE_CONFIG_DIR` and Codex home, checked as before), and
`YOICKS_HOME`, the Home's name. Not:

- a worker in a new worktree: herdr can't hand a worktree an environment (its account comes from direnv there too);
- a worker started with `yoicks agent start`, from a shell or another agent: the command knows the caller's account,
  not a Home.

**Clear** gives the replacement its Home's env again, as the Home has it then, when the old agent carries `YOICKS_HOME`
and that Home is on the same account (read from `/proc`: Linux). The values never show in the app, the API, a log or a
tool's answer. A worker is an agent like any other and can read and print its environment: give a Home only what its
workers may see.

## What it can reach {#what-it-can-reach}

An orchestrator drives its workers only through its yoicks tools, which touch nothing outside
its own Claude account. The account is an agent process's `CLAUDE_CONFIG_DIR` (default
`~/.claude`). Anything whose account differs, or can't be told, is hidden or refused. The tools are
[the `yoicks` commands](../reference/cli) but `agent wait` (a `[yoicks]` message wakes it when a worker it prompted
finishes or stops for an answer), plus `todo` for its to-do list.

The bridge gives it those tools and AskUserQuestion on its command line, and nothing else: no shell, no herdr CLI,
no file tools. Any other permission is denied without asking, and its directory's settings can't add one. Workers
themselves are ordinary agents under your own permission prompts; this boundary is about what each orchestrator,
and so each account, sees.
