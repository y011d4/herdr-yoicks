# Troubleshooting

Each entry starts from what you see. When none fits, [What to check](#what-to-check) has the bridge's own state, and
[Known limitations](#known-limitations) what doesn't work yet.

## Connecting {#connecting}

### The phone can't open the app {#phone-cant-connect}

By default the bridge listens on `127.0.0.1` only, so the phone needs a transport in front of it (a reverse proxy, a
tunnel or a VPN), and the connect link must be that transport's address: `public_url` (a Tailscale address is detected without it). A
plain VPN address needs
`host` set to it as well. See [Exposing the bridge to your phone](../guide/phone).

### The app asks for its token again {#token}

The token in the link isn't the bridge's (a 401): it was rotated (deleting `token` in the state dir and restarting
makes a new one), or the link was cut short. Open the connect pane's URL again ([Quick start](../guide/start#open)).

### No notifications, or no "Add to Home screen" {#notifications}

Both need a secure context: open the app over HTTPS, or at `http://127.0.0.1` on the PC. Then turn on Settings →
**General** → **Enable notifications** on that device and allow them in the browser
([Notifications](../guide/phone#notifications)). With the app closed, only ntfy reaches you (`notify_url`).

### The phone still shows the old app after an update {#old-app}

Close and reopen it: the service worker fetches the new version in the background.

### The connect pane prints a URL but no QR code {#no-qr}

Install `qrencode`.

## Desks {#desks}

### Start is refused {#start-refused}

The app says why. The usual ones:

- `claude auth status says authMethod "…", subscription "…": headless runs only on a claude.ai subscription`: log
  Claude Code in with a Claude subscription on the Desk's account (`claude auth status`, with its
  `CLAUDE_CONFIG_DIR`).
- `<file>: a headless orchestrator never runs with an API key`: that settings file (the account's, the orchestrator
  directory's or the managed one) sets an API key or an `apiKeyHelper`. Take it out of there.
- `its desk.json's "billing" must be …` (or `"command"`, `"tools"`): that key has a value it can't take. The shapes:
  [Configuration](./config#desk-run). Restart the bridge after the change.
- `an agent runs in its dir (pane …): end it first`: an agent in a herdr pane runs in the Desk's directory. End it
  (`/exit` in its pane).

A Desk's env can't set what would bill an API key or move its home (`ANTHROPIC_*`, `CLAUDE_CODE_USE_*`,
`AWS_BEARER_TOKEN_BEDROCK`, `HOME`, `XDG_CONFIG_HOME`), nor a relative `CLAUDE_CONFIG_DIR`
(`its CLAUDE_CONFIG_DIR is a relative path`: write it from `/` or `~/`): see [Security model](./security). To run one
Desk on other billing on purpose: [`"billing": "any"`](./config#desk-run).

A Desk that starts and then stops with `init: tools […], not […]; stopped` has other tools than its `desk.json`'s
[`tools`](./config#desk-run): its command adds one, its MCP server didn't start, or a name is misspelt. With `its command doesn't run Claude Code on a
Claude subscription`, its [`command`](./config#desk-run) brings a key or a token: take it out, or write
`"billing": "any"`.

### A Desk stopped by itself, with a warning {#crashed}

A crash restarts it, but after a fourth within ten minutes it stays stopped, with a warning, until **Start**
(its session resumed), **Clear** (a fresh one) or a bridge restart (resumed, as a running one is) ([The Desk](../guide/desk)). `bridge.log` says why it ended.

### A Desk lists none of my agents, or misses one {#agents-missing}

A Desk lists only the agents of its own Claude account, told by their process's `CLAUDE_CONFIG_DIR`
([A Desk per Claude account](../guide/orchestrators#accounts)). On a PC, an agent under **Other** in the left column is on an
account no Desk has. On macOS no Desk lists any ([Known limitations](#known-limitations)).

## Workers {#workers}

### A worker is refused: not under this Claude account {#worker-account}

`refused: <dir> is not under this Claude account (its direnv CLAUDE_CONFIG_DIR differs)`: direnv in that directory
comes to another account than the Desk's; a directory that sets no `CLAUDE_CONFIG_DIR` counts as the default one. Set
the Desk's account in an `.envrc` above the repository and `direnv allow` it
([A Desk per Claude account](../guide/orchestrators#accounts)). For a new worktree the message adds `, or can't be read`:
the `.envrc` there must be readable and allowed.

### A Codex worker is refused {#codex-refused}

It needs its account's Codex home: [Codex workers](../guide/orchestrators#codex) says when one is refused and how to
set one up.

### A new worker shows as blocked right away {#worker-blocked}

Claude Code asks it whether to trust a folder it hasn't opened before (or another question at its start). Open it from
**Needs you** and answer in its pane: once it is ready, its orchestrator is told (`[yoicks] <worker>: ready, task not
sent`) and sends the task.

## The app {#app}

### A Claude pane shows its terminal, not the chat {#no-chat}

The chat reads the pane's Claude Code transcript on this PC. One that isn't here (a session on another host or in a
container), or one under a `CLAUDE_CONFIG_DIR` the bridge can't find ([Known limitations](#known-limitations)), leaves
the pane on its terminal.

## What to check {#what-to-check}

- `curl -s http://127.0.0.1:8390/healthz` should answer `{"ok":true,"herdrConnected":true}`. No
  answer: the bridge isn't running (start it, then read `bridge.log`; it starts with herdr unless
  [`autostart`](./config#autostart) is off, and that start's output is in the plugin log). `"herdrConnected":false`:
  it can't reach herdr's socket (`$HERDR_SOCKET_PATH`, by default `~/.config/herdr/herdr.sock`).
- `herdr plugin action invoke y011d4.yoicks.status` reports the plugin's and herdr's versions,
  herdr's protocol (with a warning when it isn't a verified one) and the optional commands found
  on the PATH herdr gives plugins. Read the output with
  `herdr plugin log list --plugin y011d4.yoicks` (its `stdout`).
- The detached bridge logs to `bridge.log` in the state dir
  (`~/.local/state/herdr/plugins/y011d4.yoicks`): the version it runs, the herdr it connected
  to, and errors. It never has the token (`start` also redacts it from lines an older bridge
  wrote), but it names your paths and agents, so keep it private.

## Known limitations {#known-limitations}

- **macOS: no Claude-account checks.** An agent's Claude account is read from Linux's `/proc`.
  On macOS, the commands that need a pane's account (`overview`, `agent …`, `worktree remove`)
  refuse, an orchestrator's Desk lists none of the agents (a PC's left column has them all under **Other**), **Clear**
  relaunches without checking the account, and the CLI takes its own `CLAUDE_CONFIG_DIR` as the
  caller's account.
- **Claude Code installed with npm** runs as `node`, so `yoicks` doesn't recognize it as the
  calling agent's Claude process and falls back to its own `CLAUDE_CONFIG_DIR`. Use
  Claude Code's native installer for the agents that run `yoicks`.
- **Chat view transcripts** are found under `~/.claude/projects` and
  `~/.config/claude/<name>/projects`. On Linux, an agent with any other `CLAUDE_CONFIG_DIR` is
  found through its process environment; on macOS it isn't, and its pane keeps the terminal view.
