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
  language to answer in, a cheaper launch profile for lookups…). Created empty once and never
  overwritten.
- `.claude/settings.json` — turns Claude Code's agent view off (`claude agents`, `--bg`, `/background`), so the
  orchestrator can't start background sessions. It holds no permissions (below). `.claude/settings.local.json`
  stays yours.

The bridge runs the orchestrator in that directory as its own `claude -p` ([How a Home runs](./headless)), with
its `env`. Its Claude account is the `CLAUDE_CONFIG_DIR` that `env` sets, else the default account; a direnv
`.envrc` over the directory doesn't change it. **Clear** (in its Home's **⋮**) starts it again in a fresh
session, with the same account.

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
