# Files and directories

Every file and directory Yoicks reads or writes, by location. Each line says who writes it, then
what it is: **yoicks** (the bridge or a `yoicks` command), **you**, **Claude Code**, or another
tool. *Rewritten* means Yoicks writes it again at each bridge start and each start of that
orchestrator, so edits there are lost.

The paths are the defaults: `~/.local/share` is `$XDG_DATA_HOME` when that is set,
`~/.local/state` is `$XDG_STATE_HOME`, and the timer's `~/.config` is `$XDG_CONFIG_HOME`. Inside
herdr's plugin commands the state dir is `$HERDR_PLUGIN_STATE_DIR` and the config dir
`$HERDR_PLUGIN_CONFIG_DIR`; `$HERDR_SOCKET_PATH` moves the socket.

## herdr's directory: the config and the binary {#herdr-dir}

```text
~/.config/herdr/
├── herdr.sock           herdr: its socket, the bridge's way in
└── plugins/
    ├── config/y011d4.yoicks/
    │   └── config.json  you: the plugin's configuration
    └── github-installations/y011d4.yoicks-…/
        └── bin/yoicks   herdr, at install and update: the binary
```

`herdr plugin config-dir y011d4.yoicks` prints the config dir. Restart the bridge after editing
[`config.json`](./config): Settings in the app says which keys wait for it, and can restart it. The
periodic check, the public URL and the launch profiles can be changed there too (**General**), which writes this file; a Home's settings (**Homes**) are in [its directory](#home-dirs). A linked plugin runs [its checkout's](#checkout) `bin/yoicks` instead.

## The Homes' directories {#home-dirs}

```text
~/.local/share/herdr-yoicks/
├── desks/
│   └── <name>/                  one per Home (none: default)
│       ├── desk.json            you (and the app): its label, schedules, repositories
│       ├── env.json             you (and the app): its env, secrets among it
│       ├── state/               yoicks: not for editing
│       │   ├── session.json     its session, model, usage
│       │   ├── mcp.json         its MCP config
│       │   ├── todos.json       its to-dos
│       │   └── schedules.json   its schedules' last runs
│       ├── backups/             yoicks: desk.json, env.json, local.md before a save
│       └── orchestrator/        the orchestrator's directory
│           ├── CLAUDE.md        yoicks, rewritten: entry point
│           ├── rules.md         yoicks, rewritten: bundled rules
│           ├── local.md         you: your rules for this Home
│           └── .claude/
│               ├── settings.json        yoicks, rewritten: agent view off
│               └── settings.local.json  you: your Claude Code settings
└── removed/                     yoicks: the Homes taken out
    └── <name>-<time>/           one Home's directory, as it was
```

All of a Home is in its directory (0700; `desk.json`, `env.json` and what is in `state/` 0600): each directory of
`desks/` with a `desk.json` is a Home, named after it ([The configuration](./config#orchestrators)), and
[`config.json`](#herdr-dir) has only their order (`desk_order`). Taking a Home out (Settings → **Homes**, **Take
out…**) moves its directory to `removed/`, its env, to-dos, session and rules with it: delete it there to be rid of
them, or move it back into `desks/` to have the Home again. Deleting its directory by hand takes it out too (a running
one is stopped within a minute). A Home added under a name whose directory isn't there starts afresh.

`CLAUDE.md` imports `rules.md` (the bundled rules), then `local.md`. `.claude/settings.json` only turns
Claude Code's agent view off (no background sessions); it holds no permissions, since the bridge gives the
orchestrator its tools on its command line (an older Yoicks's allowlist there is replaced). Yoicks creates
`local.md` once, with only a comment in it, and never writes it again on its own: **Rules** in Settings (⚙) → **Homes**, on that Home, edits it
from the app, when you save there ([Editing `local.md` from the Home](../guide/orchestrators#rules)). Each orchestrator
runs in its `orchestrator/` directory; Claude Code keeps its conversation in the [account's](#claude-accounts)
`projects/`, as for any directory.

An older Yoicks kept these elsewhere: the directories in `homes/`, a Home's entry in `config.json`'s `orchestrators`
and its env in `env.json` beside it, and before that its files in `~/.local/share/herdr-yoicks/orchestrators/<name>/`
and in the [state directory](#state-dir) (`headless/`, `todos/`, `schedules/`, `backups/local-<name>.md/`). The bridge
moves them into each Home's directory at its first start: `homes/` becomes `desks/`, each entry its `desk.json` (its
`env` its `env.json`), and `config.json` keeps their order as `desk_order`. What it moves or rewrites is copied first,
as it was, to `backups/pre-desks-<time>/` in the state directory, with `env.json` and the backups of both files (they
hold the Homes' env); delete it once the Homes work. What no Home has stays where it was, named in the bridge's log.
The conversation stays in the project directory of the orchestrator's old directory, where Claude Code finds it and
goes on with it. To go back to an older Yoicks, stop the bridge and put the files back first, from that copy and
their new places (`config.json`, `env.json`, `desks/` to `homes/`, …): the older one reads only those, and would start
its Homes with no rules and no session.

## The plugin's state {#state-dir}

```text
~/.local/state/herdr/plugins/y011d4.yoicks/
├── token                       yoicks: the access token
├── bridge.log                  yoicks: the bridge's log
├── bridge.pid, bridge-run.pid  yoicks: the bridge's process ids
├── pane-profiles.json          yoicks: agents' launch profiles
├── agent-purposes.json         yoicks: the workers' purpose lines
├── backups/config.json/        yoicks: config.json before a save
├── backups/pre-desks-<time>/   yoicks: what it moved into the Homes
└── canary.json                 claude-canary.sh: the last check
```

None of these is for editing. Deleting `token` rotates it ([Security model](./security)).

## Claude Code's accounts {#claude-accounts}

```text
~/.claude/                      the default (no CLAUDE_CONFIG_DIR)
├── settings.json               you: the account's settings
└── projects/…/<session>.jsonl  Claude Code: transcripts
~/.claude.json                  Claude Code: the default's login
~/.config/claude/work/          another account: CLAUDE_CONFIG_DIR
├── settings.json               you
├── projects/…                  Claude Code
└── .claude.json                Claude Code
```

`work` is only an example: any `CLAUDE_CONFIG_DIR` is an account, and Yoicks tells accounts apart
by their `projects/` directory. It writes none of these files. Before a Home starts it reads
the account's `settings.json`, the orchestrator directory's two and the managed settings
(`/etc/claude-code/managed-settings.json`), to refuse API billing.

## Codex's homes {#codex-homes}

```text
~/.codex/                       the default (no CODEX_HOME)
├── auth.json                   Codex: the default's login
├── config.toml                 you: its settings
└── hooks.json                  herdr: its status hooks
~/.config/codex/work/           another account's: CODEX_HOME
├── auth.json                   Codex: that account's login
├── config.toml                 you
└── hooks.json                  herdr: installed there too
```

`work` is only an example: a Codex home is whatever `CODEX_HOME` names, and an account's is the
one set beside its `CLAUDE_CONFIG_DIR`, in a Home's `env` or an `.envrc`
([Codex workers](../guide/orchestrators#codex)). Yoicks reads and writes none of these files: it
sets `CODEX_HOME` for a Codex worker and checks it in the worker's process.

## Your repositories {#repositories}

```text
~/src/work/                          your repositories (example)
├── .envrc                           you (direnv): the account
├── <repo>/                          a repository a worker runs in
│   ├── .claude/settings.json        you: a worker's permissions
│   ├── .claude/settings.local.json  you: the same, local to you
│   └── .git/hooks/                  you (yoicks installs none)
└── <repo>-wt-<branch>/              yoicks via herdr: a worktree
```

The `.envrc` sets the account for everything below it, for example
`export CLAUDE_CONFIG_DIR=$HOME/.config/claude/work`. A new worktree gets its account from it, as
herdr can't give a worktree an environment. In `<branch>`, anything
but letters, digits, `.`, `_` and `-` becomes `-`.

## systemd {#systemd}

```text
~/.config/systemd/user/
├── yoicks-claude-canary.service   runs the check
└── yoicks-claude-canary.timer     hourly, once you enable it
```

`sh scripts/claude-canary.sh install` writes both; nothing runs until you enable the timer.

## A checkout of Yoicks {#checkout}

Only when you link a checkout as the plugin, or work on Yoicks.

```text
herdr-yoicks/
├── bin/yoicks                plugin-build.sh: built from source
├── orchestrator/rules.md     yoicks: the bundled rules
├── scripts/claude-canary.sh  yoicks: the Claude Code check
├── .claude/settings.json     yoicks: allows redeploy.sh main
└── .git/hooks/               you (the repository ships none)
```
