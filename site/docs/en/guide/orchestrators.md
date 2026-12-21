# Orchestrators: rules and accounts

Orchestrators are Claude Code agents you talk to, which hand the work to other agents and report
back. Each is a Desk with a directory of its own ([Files and directories](../reference/files#desk-dirs)), which you
add in the app (Settings → **Desks**, **+**) or by hand, and opening the app lands on one's **Desk**.

## Its directory {#its-directory}


For each Desk, the plugin keeps the orchestrator's directory,
`~/.local/share/herdr-yoicks/desks/<name>/orchestrator/` (under `$XDG_DATA_HOME` when set; the rest of
[its Desk's directory](../reference/files#desk-dirs) is Yoicks's), writing it when the bridge starts and again each
time it starts that orchestrator:

- `CLAUDE.md` — names the orchestrator and imports the two files below.
- `rules.md` — the rules bundled with the plugin ([`orchestrator/rules.md`](https://github.com/y011d4/herdr-yoicks/blob/main/orchestrator/rules.md)):
  how to start workers, follow them, report, and clean up after them.
- `local.md` — **yours**: this orchestrator's own rules (which repositories it takes on, the
  language to answer in, a cheaper launch profile for lookups…). Created once, with only a comment
  in it, when there is none; after that only you change it, in an editor or [from its Desk](#rules).
- `.claude/settings.json` — turns Claude Code's agent view off (`claude agents`, `--bg`, `/background`), so the
  orchestrator can't start background sessions. It holds no permissions (below). `.claude/settings.local.json`
  stays yours.

The bridge runs the orchestrator in that directory as its own `claude -p` ([The Desk](./desk)), with
its env ([`env.json`](../reference/config#env-json)). Its Claude account is the `CLAUDE_CONFIG_DIR` that env sets, else the default account; a direnv
`.envrc` over the directory doesn't change it. **Clear** (in its Desk's **⋮**) starts it again in a fresh
session, with the same account.

### Editing `local.md` from the Desk {#rules}

**Rules** in Settings (⚙) → **Desks**, on that Desk (a stopped Desk has it too), opens that orchestrator's rules over Settings (Back, ✕ or Escape closes just that sheet): two tabs,
one per file its `CLAUDE.md` loads. **Your rules** is its `local.md`, in an editor with a preview
(**Edit** / **Preview**); **Save** writes the file. **Built-in rules** is the `rules.md` Yoicks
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
  [Desk's directory](../reference/files#desk-dirs) (`backups/local.md/`, the
  newest 20).
- **Limits.** UTF-8 text of at most 64 KB. A `local.md` that is a symbolic link (into your
  dotfiles, say) is neither shown nor saved: the sheet reads that one file and never what a link
  points at. Edit it where it lives; a change to it isn't told either (its next start reads it). A line that imports a file from outside the
  directory (`@~/notes.md`, `@/…`, `@../…`) is not loaded for an orchestrator: Claude Code asks for
  an approval that its `claude -p` can't give, and the sheet says so. Keep secrets out of it: the
  text goes into every turn.

### What to put in `local.md` {#local-md}

What this Desk is for, in your words: the bundled rules say how to run workers, and yours say where and how far. For
example (the paths and the profile are an example's):

```markdown
- Take on these repositories, and ask before any other: ~/src/work/api, ~/src/work/web.
- Answer in Japanese.
- For a lookup that changes no code, start the worker with the `claude-haiku` launch profile.
- After a merge in ~/src/work/web, the worker may deploy with `make deploy` once `make test` passes there.
  Deploy nowhere else.
- Ask before running more than three workers at once.
```

A launch profile it names must be in `config.json`'s `launch_profiles` (`"claude-haiku": { "argv": ["claude",
"--model", "haiku"] }`, say; [Configuration](../reference/config)). The bundled rules
never suggest a deploy: it deploys after a merge only where your rules say so (as the fourth line does).

## A Desk per Claude account {#accounts}

An orchestrator sees and drives only the agents of its own Claude account ([What it can reach](#what-it-can-reach)),
so a work Desk and a personal one stay apart. To set one up for a second account (`work` is an example):

1. Log that account in once: run `claude` with `CLAUDE_CONFIG_DIR=~/.config/claude/work` and log in there.
2. Give the Desk that account: its `CLAUDE_CONFIG_DIR` in its `env.json` ([A Desk's env](../reference/config#env-json)),
   from the app (Settings → **Desks**, that Desk's **Label, account and environment**, or **+** for a new Desk) or by
   hand:

   ```json
   { "CLAUDE_CONFIG_DIR": "~/.config/claude/work" }
   ```

   (in `desks/work/env.json`). A Desk with none is on the default account: no `CLAUDE_CONFIG_DIR` at all (set to `~/.claude`, Claude Code reads
   another login file). A new Desk, or a changed account, waits for the bridge's restart: Settings says so and has
   **Restart the bridge…**.
3. For its repositories, set the same account in a direnv `.envrc` above them, one per organization directory, say:

   ```sh
   # ~/src/work/.envrc
   export CLAUDE_CONFIG_DIR=$HOME/.config/claude/work
   ```

   and `direnv allow` it. A worker the Desk starts gets the Desk's account in its new tab (or worktree), but is refused where the
   directory's direnv comes to another account, and a directory that sets no `CLAUDE_CONFIG_DIR` counts as the default
   one: with direnv installed, a second account's repositories need this `.envrc` (else `refused: <dir> is not under
   this Claude account (its direnv CLAUDE_CONFIG_DIR differs)`). A new worktree is refused where direnv can't tell its
   account too, as `worktree remove` goes by it.
4. Check it: each Desk lists only its own account's agents. On a PC, an agent under **Other** is on an account no Desk
   has.

### Recommended Claude Code settings {#claude-settings}

A worker runs in a herdr pane that you may be watching only from a phone, where a dialog Claude Code opens by itself
waits for a key nobody presses. For each account, put these in its `settings.json` (`~/.claude/settings.json` for the
default one, `$CLAUDE_CONFIG_DIR/settings.json` for another), merged into what it already has; Yoicks writes none of
these files:

```json
{
  "env": { "CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY": "1" },
  "skipAutoPermissionPrompt": true,
  "permissions": { "defaultMode": "default" }
}
```

- `CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY`: no "How is Claude doing this session?" survey. Yoicks sets it for the
  workers it starts; this covers the agents you start yourself.
- `skipAutoPermissionPrompt`: no one-time notice when a session enters auto mode. Only an account's settings (or
  managed settings) can set it, not a repository's.
- `permissions.defaultMode`: the mode every session starts in, your choice (`default` asks before edits and
  commands; `acceptEdits`, `auto`…). Left unset, Claude Code may start some logins in auto mode by itself and say so
  in a dialog.

An orchestrator isn't affected either way: a Desk runs headless, in a permission mode of its own.

## Codex workers {#codex}

A worker started from a `codex` launch profile (any profile whose `argv[0]` is `codex`) logs in from
its **Codex home**: `CODEX_HOME`, by default `~/.codex`. With one for all, every Desk's Codex workers
would share one ChatGPT login, and a work repository's code would go to a personal account. So each
Claude account has its own Codex home, the `CODEX_HOME` set beside its `CLAUDE_CONFIG_DIR`:

- in the Desk's env ([`env.json`](../reference/config#env-json); an absolute path, a leading `~` is expanded), which the
  worker's new tab, workspace or worktree gets; or
- in the direnv `.envrc` over the directory it starts in.

The Desk's own wins, else the directory's. A Codex worker is refused, before anything starts, where:

- the Desk isn't on the default Claude account and neither sets a Codex home. Codex would then run
  on `~/.codex`, the default account's login, without anyone having said so. To use that one
  anyway, say so: `"CODEX_HOME": "~/.codex"`. A Desk on the default account with none set uses
  `~/.codex`, as before.
- the directory's `.envrc` sets another Codex home than the Desk's.

Once it is up, the Codex home its process runs on is checked, as its Claude account is: on another
one it is stopped again (a new worktree is kept). **Clear** keeps the old agent's Codex home. Which
Desk lists a Codex worker still goes by its `CLAUDE_CONFIG_DIR`, as for any agent. A worker of
another kind gets the Desk's `CODEX_HOME` in its new tab as well, unchecked, so a `codex` it runs
itself (a review tool's, say) is on that login too.

To set one up for an account (`work` is an example):

```sh
mkdir -p ~/.config/codex/work   # Codex refuses a CODEX_HOME that doesn't exist
CODEX_HOME=~/.config/codex/work codex login                      # that account's login
CODEX_HOME=~/.config/codex/work herdr integration install codex  # herdr's status hooks
```

Then name it in the Desk's `env` (`"CODEX_HOME": "~/.config/codex/work"`, beside its
`CLAUDE_CONFIG_DIR`; restart the bridge) and in the `.envrc` that sets the account for its
repositories (`export CODEX_HOME=$HOME/.config/codex/work`, then `direnv allow`). A new Codex home
starts without your `~/.codex/config.toml`: copy it over for the same settings.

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

What it sends a worker (`agent_prompt`, `agent_start`'s first task) reaches it only as a message: control characters
are taken out (line breaks and tabs stay), and a text starting with `!` (which Claude Code would run as a shell
command) or with `/` (a slash command) other than `/exit` is refused, the orchestrator told why.

Nor does it start a worker in or above a Claude account's config dir (its own, the default `~/.claude`, every Desk's
`CLAUDE_CONFIG_DIR`), a Codex home (`~/.codex`, every Desk's `CODEX_HOME`) or Yoicks' own config, state and data dirs,
whatever `outside_repo` says, and a new worktree of a repository that is in or above one neither: the worker's shell,
and the folder trust it asks you for, would reach that account's login and sessions. Paths are compared with their
symbolic links resolved, and the worker opens in the directory that was checked. The refusal doesn't say which dir it
hit.

### Claude Code's prompt suggestions {#prompt-suggestions}

After a turn, Claude Code can grey a suggested next prompt into a worker's empty input box. Read as
text, it looks typed, so an orchestrator could take it for something you asked. Yoicks turns them off for
the workers it starts: the shell it opens for one (a new tab, workspace or worktree, and a Clear's new pane) gets
`CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION=false`, which wins over Claude Code's `promptSuggestionEnabled` setting. For
the agents it didn't start, what an orchestrator reads of a worker's screen (`agent_read`, `overview`) leaves the
greyed text out of the input line; typed text and anything else on the screen stay. There is nothing to configure.

That shell also gets `CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY=1`: Claude Code's "How is Claude doing this session?"
survey waits in the pane for an answer nobody watching from a phone gives. For the agents you start yourself, set it
in the account's settings ([Recommended Claude Code settings](#claude-settings)).

### Claude Code's auto memory {#auto-memory}

Claude Code's [auto memory](https://code.claude.com/docs/en/memory) is the notes it writes for itself and loads in
later sessions, under the account's config dir (`projects/<project>/memory/`). Yoicks turns it off in the Claude Code
it starts, on every account: the shell it opens for a worker (above) and each Desk's own environment get
`CLAUDE_CODE_DISABLE_AUTO_MEMORY=1`. CLAUDE.md files still load, and so do a Desk's rules. A Desk whose
[`env.json`](../reference/config#env-json) sets the variable itself keeps its value (`0` turns auto memory on for it).
