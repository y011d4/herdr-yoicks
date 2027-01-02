# Configuration


## Where each thing is decided {#where}

Each behavior of Yoicks is decided in one of [five places](#sources). When something happens that you didn't
expect, this page says where it was decided, and so where to change it, or that you can't.

### The five sources {#sources}

| Source | What it is | Who edits it |
|---|---|---|
| **Built in** | the [`yoicks` binary](./files#herdr-dir), with the orchestrator rules bundled into it ([`orchestrator/rules.md`](https://github.com/y011d4/herdr-yoicks/blob/main/orchestrator/rules.md)) | nobody: it changes with a Yoicks update |
| **`config.json`** | the plugin's configuration ([where](./files#herdr-dir)) | you |
| **A Desk's files** | [its directory](./files#desk-dirs), `desks/<name>/`: `desk.json` (its label, color, repositories, schedules and early compaction) and `env.json` (its [env](#env-json)) | you, or the app |
| **An orchestrator's files** | [its directory](./files#desk-dirs) | Yoicks rewrites `CLAUDE.md`, `rules.md` and `.claude/settings.json`; `local.md` and `.claude/settings.local.json` are yours |
| **Claude Code settings** | [an account's](./files#claude-accounts), [a repository's](./files#repositories), an orchestrator's | Yoicks writes only the orchestrator's `.claude/settings.json` |
| **Outside Yoicks** | herdr, git, direnv, `gh`, systemd, GitHub, your network transport | you, with those tools |

### Desks and orchestrators {#where-desks}

| Behavior | Decided by | Where |
|---|---|---|
| Which Desks exist, their names, labels and order | their directories | each directory of `desks/` with a `desk.json` is one, named after it, its `label` in it (none: one named `default`); their order is `config.json`'s `desk_order`. By hand, or in the app: Settings (⚙) → **Desks**, on that Desk, and **+** or **Add a Desk** for one more |
| The Claude account each runs under | its `env.json` | `CLAUDE_CONFIG_DIR` ([`env.json`](#env-json)); without it, the default account (a direnv `.envrc` over its directory doesn't count) |
| The program an orchestrator runs | built in | always `claude -p`, as the bridge's own child ([The Desk](../guide/desk)), whatever `launch_profiles` says; through a command of yours where its `desk.json` has a [`command`](#desk-run) |
| How it hands out work, follows workers, reports and cleans up | built in | its [`rules.md`](./files#desk-dirs) |
| Which repositories it takes on, the language it answers in, when it may deploy… | you | its [`local.md`](./files#desk-dirs), in an editor or from the app (Settings → **Desks** → **Rules**) |
| What an orchestrator may run | built in | the bridge's command line: AskUserQuestion and its Yoicks tools, no shell, or else exactly the [`tools`](#desk-run) of its `desk.json`. Its directory's settings can't add any |
| Seeing and driving only its own account's agents | built in | can't be turned off ([What it can reach](../guide/orchestrators#what-it-can-reach)) |

### Workers {#where-workers}

| Behavior | Decided by | Where |
|---|---|---|
| The tools an orchestrator drives workers with | built in | [the `yoicks` commands](./cli), as tools, plus `todo` |
| Which programs a worker can be started with | `config.json` | `launch_profiles`, merged over the built-in `claude`, `codex` and `opencode`; in the file, or in the app: Settings → **General**. Yoicks keeps no list of allowed programs (herdr starts the agent kinds it supports) |
| Which profile to use when (a cheaper one for lookups, say) | you | `local.md` |
| Where a new worktree goes | built in | [next to its repository](./files#repositories) |
| A worker's Claude account | built in | the orchestrator's; refused where the directory's direnv comes to another account (a directory without `CLAUDE_CONFIG_DIR` counts as the default account), and for a new worktree also where direnv can't tell (`worktree remove` goes by it) |
| A Codex worker's login | `env.json`, or outside Yoicks | its account's [Codex home](./files#codex-homes): its `env.json` `CODEX_HOME`, else the `CODEX_HOME` of an [`.envrc`](./files#repositories) over the directory. With neither, refused unless the Desk is on the default Claude account ([Codex workers](../guide/orchestrators#codex)) |
| A worker's Claude Code prompt suggestions | built in | off in the shell Yoicks opens for it (`CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION=false`), and an orchestrator's reads of a screen leave them out ([Prompt suggestions](../guide/orchestrators#prompt-suggestions)) |
| A worker's Claude Code session survey | built in | off in the shell Yoicks opens for it (`CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY=1`); for the agents you start yourself, [your account's settings](../guide/orchestrators#claude-settings) |
| A worker's own permissions and prompts | Claude Code settings | [its account's](./files#claude-accounts) and [its repository's](./files#repositories), as for any Claude Code session; Yoicks writes none. You answer its prompts in its pane |
| The purpose line under a worker's name | the orchestrator | `agent_start`'s `purpose`, which the bundled rules ask for |

### How a Desk runs {#where-headless}

| Behavior | Decided by | Where |
|---|---|---|
| Starting it | you, on its Desk | **Start**, which resumes its session; a bridge restart resumes the ones that ran |
| Subscription only (refusing API-key billing) | built in; you, for a Desk whose `desk.json` says otherwise | [`billing`](#desk-run) |
| Restarting after a crash, stopping with the bridge | built in | [The Desk](../guide/desk) |
| Its model | you, on its Desk | kept in [its directory](./files#desk-dirs) and passed at each start |
| Compact, Clear, Stop | you, on its Desk | its **⋮** |
| Reading a `local.md` that changed while it runs | you, on its Desk | its **⋮** → **Reload rules**, or Settings → **Desks** → **Rules** → **Reload now** (the same session); else its next start |
| Putting a question off, answering it later, dismissing it | you, on its Desk; the bridge too, when a wake-up finds it open for a minute or more | [Questions](../guide/desk#questions); what the orchestrator does with a deferred question is in the bundled rules |
| The usage line (`5h · 7d · ctx`) and the orange hint from 70% of the context | built in | from Claude Code's own stream and its `get_usage` (the per-model limits); nothing to configure |

### Reaching the bridge {#where-network}

| Behavior | Decided by | Where |
|---|---|---|
| Bind address and port | `config.json` | `host`, `port` (`HERDR_YOICKS_HOST` and `HERDR_YOICKS_PORT` win) |
| The URL in the connect QR | `config.json` | `public_url`, in the file or in the app's Settings; unset, Tailscale is detected |
| The transport (`tailscale serve`, a reverse proxy, a tunnel) | outside Yoicks | [Exposing the bridge to your phone](../guide/phone) |
| The bearer token, loopback by default, no requests out unless asked | built in | [Security model](./security) |

## config.json {#keys}

Configuration is entirely optional — the bridge runs with working defaults. To
change anything, create a `config.json` in the plugin config dir. Print that dir
with:

```bash
herdr plugin config-dir y011d4.yoicks
```

Every key is optional; include only the ones you want to override. The full shape,
with defaults, is:

```json
{
  "host": "127.0.0.1",
  "port": 8390,
  "public_url": null,
  "notify_url": null,
  "desk_order": [],
  "launch_profiles": {
    "claude": { "argv": ["claude"] },
    "codex": { "argv": ["codex"] },
    "opencode": { "argv": ["opencode"] }
  }
}
```

| Key | Default | Takes effect | In the app |
| --- | --- | --- | --- |
| [`host`](#host) | `127.0.0.1` | at the bridge's restart | shown (Settings → **General**) |
| [`port`](#port) | `8390` | at the bridge's restart | shown (Settings → **General**) |
| [`public_url`](#public-url) | none | when the connect pane next builds its link | Settings → **General** |
| [`notify_url`](#notify-url) | none | at the bridge's restart | not shown |
| [`desk_order`](#desk-order) | by name | at the bridge's restart | Settings → **Desks** (**Move earlier**, **Move later**) |
| [`launch_profiles`](#launch-profiles) | `claude`, `codex`, `opencode` | at the bridge's restart | Settings → **General** |
| [`canary`](#canary) | on | at the check's next run | Settings → **General** |
| [`autostart`](#autostart) | on | at the herdr server's next start | not shown |

### `host` {#host}

Bind address. Keep `127.0.0.1` and put a transport in front of it (see
[Exposing the bridge to your phone](../guide/phone)). Binding
to a LAN/VPN IP serves plain HTTP directly (works, but the PWA then runs without a
secure context: no service worker, no system notifications).

### `port` {#port}

The bridge's port (default 8390).

### `public_url` {#public-url}

**The main switch for remote access**: the base URL your phone uses
to reach the bridge, e.g. `"https://herdr.example.com"` (reverse proxy or Cloudflare
Tunnel), an ngrok URL, or `"https://gram.your-tailnet.ts.net"` (Tailscale). The
connect QR pane builds its link from this. When unset, the pane falls back to
auto-detecting Tailscale (serve HTTPS address, else tailnet IP), then to
`http://127.0.0.1:<port>` — so set it for any transport other than Tailscale. See
[Exposing the bridge to your phone](../guide/phone).

### `launch_profiles` {#launch-profiles}

Named agent launch profiles, for an orchestrator's `agent_start` (its `profile`),
`yoicks agent start --profile`, Clear and `POST /api/agents`. Each entry is `{ "argv": [...] }`; `argv[0]` is an agent kind herdr knows (`claude`, `codex`,
`opencode`, …; herdr picks the executable for it) and the rest are fixed flags (a caller,
the API's `POST /api/agents` too, picks a *profile name*, never a raw command). Your
entries merge over the built-in defaults shown above (same name overrides its `argv`; a new name is
added; a malformed entry is ignored). Use it to add variants, e.g.
`"claude-yolo": { "argv": ["claude", "--dangerously-skip-permissions"] }`.
They can be changed in the app too (Settings → **General**).
A `codex` profile's workers run on their Desk's Codex home, the `CODEX_HOME` in its `env`: see
[Codex workers](../guide/orchestrators#codex).

### `desk_order` {#desk-order}

The order of your Desks, by name (one it doesn't name comes after, by name). The Desks themselves are no key of this
file: see the next section.

### Desks: their directories {#orchestrators}

Your **orchestrators**: Claude Code agents you talk to, which hand the work to other agents and report back. Each is a
Desk with a directory of its own, `desks/<name>/` in the data directory ([Files and directories](./files#desk-dirs)):
each directory there with a `desk.json` is one, named after it (none: one named `default`). Its `desk.json` is
`{ "label", "color", "repos", "schedules", "auto_compact", "billing", "command", "tools" }`: `label` is its title on the phone, `color` its color in the app ([The Desk](../guide/desk#layout): one of `red`, `orange`, `lime`, `green`, `cyan`, `blue`, `violet`, `pink`; left out, none), read each minute and after a save, so no restart. The environment it starts with is in its
[`env.json`](#env-json), beside it — typically
`CLAUDE_CONFIG_DIR` to pick its Claude account (`"~/.config/claude/work"`; a leading `~` is expanded, a relative path is refused), so you can keep, say, a work and a
personal orchestrator apart. Each runs as the bridge's own `claude -p` ([The Desk](../guide/desk)). Its
`schedules` wake it at set times, or when a command finds something new ([Schedules](../guide/schedules)): read each
minute, they need no restart. Its
`repos` are the repositories you usually work in (directories, `~` expanded): its composer offers them, to say which one a
message is about ([The Desk](../guide/desk)); the app reads them as they are, so they need no restart either. Its
`auto_compact` is the context, in tokens, past which the bridge compacts it early, between turns and while none of its
workers is working ([Compacting early](../guide/desk#auto-compact)): left out, 150000; `0` never; anything else under
50000 is read as left out. The bridge reads it each minute and after a save: no restart. Its `billing`, `command` and
`tools` let it run off the subscription, by another command or with other tools ([below](#desk-run)). The
plugin sets up each one's directory itself (see [Orchestrators](../guide/orchestrators)), and you start it from
its Desk (**Start**; the Desk opens even while it is stopped). An `orchestrators` key in `config.json` itself isn't
read: the Desks are their directories.

#### A Desk's `billing`, `command` and `tools` {#desk-run}

A Desk runs `claude` on your Claude subscription, with Yoicks' tools. Three keys of its `desk.json` change that, for that
Desk alone: **without them, nothing changes**. Each stands on its own, you write them by hand on the PC (the app doesn't
show them, and a save from it keeps them), and each waits for a restart, as Settings then says. A value of another shape
than these is never skipped over: that Desk's **Start** is refused, naming the key.

To choose a Desk's tools yourself, still on your subscription:

```json
{
  "label": "Side",
  "tools": ["AskUserQuestion", "WebFetch"]
}
```

`tools` doesn't add to Yoicks' tools, it replaces them: **that Desk has none of Yoicks' own**.

To run a Desk on another service, say so in its `desk.json`:

```json
{
  "label": "Work",
  "billing": "any"
}
```

and write the service in its [`env.json`](#env-json), by hand too:

```json
{
  "ANTHROPIC_BASE_URL": "https://llm.example.com",
  "ANTHROPIC_AUTH_TOKEN": "…"
}
```

**`billing`**: `"any"`, its only value, lets this Desk run on something other than a Claude subscription: an API key, or
another service Claude Code can talk to. Left out, every check stays ([Security](./security#billing)). Write what it runs
on in its [`env.json`](#env-json) by hand (`ANTHROPIC_BASE_URL`, `ANTHROPIC_AUTH_TOKEN` and the like, which the app
doesn't set), or have its `command` set it: a key in the PC's own environment reaches no Desk. Know before you use it:

- **Yoicks doesn't show what it costs.** Look at the service's own page.
- **Each wake-up is billed**, not only your messages: a schedule that fires, a worker that finishes.
- **A wrong key isn't noticed at Start**, only at the first message, whose turn then fails.
- A model with a small context needs a lower `auto_compact` than the default 150000, or `0` to leave it to Claude Code.

**`command`**: the command that runs in `claude`'s place, a list of words. The first is the program: a name on the
`PATH`, or a path from `/` or `~/` (a leading `~/` is expanded in every word). No shell reads it. The bridge's arguments
come after yours, and it has to end in Claude Code run with them, all of them:

```sh
#!/bin/sh
# ~/bin/claude-files.sh: with an MCP server of its own
exec claude --mcp-config="$HOME/files-mcp.json" "$@"
```

Its Desk lists that server's tools, by the name `files-mcp.json` gives it (`files`):

```json
{
  "label": "Side",
  "command": ["~/bin/claude-files.sh"],
  "tools": ["mcp__files__read", "mcp__files__write"]
}
```

It is also run with `--version` before each start and, without `"billing": "any"`, with `auth status --json`: the
subscription is checked through it, and again in the session it starts, so one that brings an API key, a token or a cloud
provider of its own is stopped. Other settings, such as an address or a header (`ANTHROPIC_BASE_URL`,
`ANTHROPIC_CUSTOM_HEADERS`), can't be seen: set none there without `"billing": "any"`. It gets the Desk's environment (a few variables such as `HOME` and `PATH`, and its `env.json`), not
the PC's; write the account (`CLAUDE_CONFIG_DIR`) in `env.json`, which the bridge reads too, not in the command.

**`tools`**: the only tools this Desk has, by their full names: Claude Code's own (`WebFetch`) and those of an MCP server
your command adds (`mcp__<server>__<tool>`, with an `--mcp-config=` of its own, as above). They replace
Yoicks' tools: it gets none of them (no workers, to-do list, schedules, pages or search of its own), nor the bundled rules, which are
about them; its `local.md` stays. `["AskUserQuestion"]` is a Desk that only talks.

- The tools Claude Code reports as it starts must be exactly these. One more, one missing or one of another name, and
  the bridge stops the Desk before it uses any. Nothing else would stop a tool the command adds by itself.
- Claude Code's permission rules decide which uses ask you first ([Questions](../guide/desk#permissions)): a rule in the
  account's settings that allows a tool lets it run unasked. A tool that isn't in the list is refused without asking. A
  command that turns the permissions off (`--dangerously-skip-permissions`) is stopped.
- The chat shows the uses of an MCP server's tool and their results, not those of Claude Code's own tools.

### `notify_url` {#notify-url}

Optional [ntfy](https://ntfy.sh) topic URL for background push
notifications, e.g. `https://ntfy.example.internal/herdr` for a **self-hosted**
ntfy instance. When unset (default) the bridge pushes nothing out (what else
reaches the network: [Security](./security#network)). If you want pushes while the app is closed: self-host ntfy, bind it to
your tailnet, point the ntfy Android app at the same topic.

### `canary` {#canary}

`false` turns off `scripts/claude-canary.sh`, the periodic check of Claude Code for
the Desks (see [Checking Claude Code](../development#checking-claude-code)).

### `autostart` {#autostart}

`false` keeps the bridge from starting with herdr. Each time the herdr server starts (after a reboot, say), the
plugin's startup hook runs `start`, which does nothing while a bridge runs; with `false` it does nothing at all, and the
bridge starts only from the start action or the `server` pane. Its output is in
`herdr plugin log list --plugin y011d4.yoicks` (`"event": "startup"`).

## A Desk's env: its `env.json` {#env-json}

Each Desk's environment is in its directory's `env.json`, `desks/<name>/env.json`:

```json
{ "CLAUDE_CONFIG_DIR": "~/.config/claude/work", "CODEX_HOME": "~/.config/codex/work", "GH_TOKEN": "…" }
```

It may hold secrets (a token for the orchestrator's tools, say), so `config.json` and `desk.json` keep none and can be
shared or shown as they are. The Desk's directory, its `desk.json` and its `env.json` are kept to their owner: a save
from the app writes them, and their backups, with mode 0600 (the directory 0700), and one that others can read (made
by hand: 0644 under the usual umask) is made so at the bridge's start and by its look at the files each minute, with a
line in `bridge.log`. A symbolic link and its target are left as they are.

An `env` in a Desk's `desk.json` isn't read. An `env.json` that can't be read or isn't a JSON object keeps its Desk from
starting (rather than start it without its account); the others run, and the app can't save over it.

**Applying changes:** the bridge reads the config (and the Desks' files) once, at its start, so it has to restart after an edit
(`public_url`, `canary` and the Desks' `schedules` are read each time they are used, and need none). Within a minute of the edit,
**Settings** in the app says which keys it hasn't taken up yet, and **Restart the bridge…** there restarts it:
the Desks that run are stopped and resumed on their sessions (a turn in progress is cut short, and its Desk is
told), and the app reconnects in a few seconds. At the PC it is `herdr plugin action invoke y011d4.yoicks.stop`,
then `…start`. The app's restart is refused where it couldn't follow it or the bridge couldn't come back: a
`config.json` that isn't a JSON object, and a changed `host` or `port` (the phone's way in goes through the
old one): restart those at the PC.

**In the app:** what `config.json` says shows in **Settings** (**⚙** at the bottom of the rail of Desks: a PC's at the left, a phone's in the drawer its Desk's square opens), in two parts. **General** has what belongs to the bridge as a
whole: the periodic check, the public URL, what the bridge listens on and the launch profiles. Above those it has
this device's own settings, which its browser keeps and no file has, so each phone or PC sets its own:
**Enable notifications** and **Play sounds** ([Notifications](../guide/phone#notifications)), and **Terminal editing
keys** for a PC's composer ([Agents and panes](../guide/app#pane-view-gestures)). **Desks**
has each Desk's own entry, on the Desk that is on screen when Settings opens (another is picked with the chips at a phone's top, or the list at the left on a PC): its **Rules**, its **Schedules**
and, under **Label, account and environment**, its entry itself (a stopped Desk has all of them too).
Neither part shows `notify_url` (an ntfy topic's address is a secret: only where it goes) nor the value of an `env`
variable other than `CLAUDE_CONFIG_DIR` and `CODEX_HOME` (only its name).

Some of it can be changed there:

- **A Desk** (Settings → **Desks**, on that Desk, under **Label, account and environment**): its label, its **Color** (`color`), its Claude account directory (`CLAUDE_CONFIG_DIR`) and its
  Codex home (`CODEX_HOME`), its **Repositories** (`repos`, one directory per line), **Compact early** and the tokens past
  which it does (`auto_compact`), its place among the Desks (**Move earlier**, **Move later**), and taking it out
  (**Take out…**, only while it is stopped: [its directory](./files#desk-dirs), with its `local.md`, its to-do list,
  its session and its env, moves to `removed/`, where you delete it, or move it back to have it again).
- **A Desk's other `env` variables**, in the same form, by name alone: **Replace** gives one a new value, **Take
  out** removes it, **Add a variable** adds one. A value is hidden as you type it, as a password (the eye beside it
  shows it), and never shown once saved: the bridge doesn't send it back, so the app can't show it or bring it back
  once it is taken out (the backups in its directory on the
  PC have it). What a Desk's Start would refuse can't be set there either (`ANTHROPIC_*` and the like, `HOME`; not for a Desk with [`"billing": "any"`](#desk-run)
  either), but can be taken out.
- **One more Desk:** the same form for a new one, in Settings → **Desks**: **+** after the Desks on a phone (at its top, in the
  row of Desks, which is there with a single Desk too, and after the chips in Settings), **+** or **Add a Desk** after the Desks on a PC (on the
  rail and in Settings' list, and on the screen shown when there is no Desk at all). Each opens Settings on that form. Its name can't be changed
  afterwards: its directory, its to-do list and its session go by it.
- **The periodic Claude Code check** (`canary`), as a switch in Settings → **General**, saved at once.
- **The public URL** (`public_url`), in Settings → **General**: **Edit** under its row. It is where the **Connect phone** QR
  points, so the token goes to it: an http(s) address, and the notification on the PC says the new one.
- **The launch profiles** (`launch_profiles`), in Settings → **General**: **Edit** under a profile's row changes its command, one
  argument per line, the program first (`claude`, `codex`…); **Add a profile** adds one (its name then stays, as a
  Desk's). One of your own can be taken out (**Take out…**), a built-in one you set put back (**Put back as built in…**). Yoicks refuses no
  program (whoever can reach the app can already run anything in a pane); herdr starts the agent kinds it supports
  (`herdr agent start --help`). The bridge takes them up when it restarts.
- **A Desk's schedules** (Settings → **Desks** → **Schedules**, a stopped Desk's too): each with when it runs and what it did
  last, a switch that turns it on or off at once, and its editor (a tap on it, or **+ Add a schedule**), with **Run
  now** and **Delete…** ([Schedules](../guide/schedules)).

A change to a Desk or a launch profile waits for the bridge's restart, as one made in the file: Settings
says so, in a banner at its top over both parts, and has **Restart the bridge…**. A Desk's schedules don't: they are taken up within a minute.

The rest is changed at the PC, in the file: `host` and `port` (a change from the phone could leave it outside), and
`notify_url`. A save from the app
leaves all of those, and anything else in the file, as it was, in the order it was (the file is re-indented with two
spaces the first time a save changes it). It replaces the file only
when it still is what the app read: when it changed meanwhile, the app shows it again and the change is yours
to make again. What a save replaces is kept (`config.json`'s in the state directory's `backups/config.json/`, a Desk's files in its directory's `backups/`, the newest 20 of each, 0600), and
herdr shows a notification on the PC naming the keys that changed (and the `env` variables and launch profiles, by name). A `config.json` that is a symbolic link, or
that isn't a JSON object, can't be changed from the app.

A Desk's env goes into its `env.json`, never into `config.json` or its `desk.json`: see [A Desk's env](#env-json), with the files' mode.

**Environment overrides:** `HERDR_YOICKS_HOST` and `HERDR_YOICKS_PORT` take
precedence over `config.json` for `host`/`port` (`public_url` and `notify_url` are
config-file only). Effective precedence is env var → `config.json` → built-in
default.
