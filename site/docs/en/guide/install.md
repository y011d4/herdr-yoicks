# Install

## Requirements {#requirements}


- [herdr](https://herdr.dev) >= 0.9.5 (see [Compatibility](#compatibility))
- Linux on amd64 or arm64. macOS (Apple silicon and Intel) is experimental.
- Claude Code (`claude`, from its native installer: see [Known limitations](../reference/troubleshooting#known-limitations)
  for npm's), logged in with a Claude subscription. The Desks run it, never on an API key. The versions it is
  checked on: [Compatibility](#compatibility).
- Nothing else to install: the plugin is one prebuilt binary, which the install downloads
  and checks with the usual `sh`, `curl` or `wget`, and `sha256sum` or `shasum`. No Node.js,
  no Go.
- To use it from your phone, a way to reach the bridge — a reverse proxy, a tunnel, or a VPN
  (see [Exposing the bridge to your phone](./phone)).
  Tailscale is one easy option, not a requirement. On the PC, its browser reaches the bridge as it is.
- Optional commands, used when present:
  - `git` >= 2.31 — branch names on the cards, worktrees, a worker started only in a checkout
  - `qrencode` — the connect QR code (without it, the connect pane prints the URL)
  - `tailscale` — the connect URL is detected when the bridge is behind `tailscale serve`
  - `direnv` — per-directory Claude accounts for workers, a new worktree's included ([The `yoicks` commands](../reference/cli))
  - `gh` — `worktree remove` recognizes squash-merged branches

## Compatibility {#compatibility}


| | Status |
| --- | --- |
| Linux amd64 | Supported, used daily |
| Linux arm64 | Supported: CI runs the tests (including a bridge against a fake herdr) on arm64; not yet run against a real herdr |
| macOS arm64 / amd64 | Experimental: both are built; CI runs the unit tests on arm64 only. Not yet run against a real herdr; see [Known limitations](../reference/troubleshooting#known-limitations) |
| herdr | 0.9.5 (socket protocol 22) verified. With another protocol the bridge logs a warning in `bridge.log`, and `status` shows it |
| Claude Code | The last 10 published versions that pass the nightly check of the Desks' `claude -p` stream and a worker's questions in its terminal ([the supported versions](../development#supported-versions)), and the chat view's transcript format. On another version a Desk shows a warning, for its own `claude` or its workers', and keeps running |

Windows isn't supported (herdr doesn't run there). The binaries are statically linked
(`CGO_ENABLED=0`), so any Linux distribution works, glibc or musl.

## Setup {#setup}


Install a release straight from GitHub:

```bash
herdr plugin install y011d4/herdr-yoicks --ref v0.1.0
```

No clone, no build: `herdr plugin install` runs the manifest `[[build]]` step,
`scripts/plugin-build.sh release`, which downloads that version's binary for your OS and CPU from the
[GitHub releases](https://github.com/y011d4/herdr-yoicks/releases) and checks it
against the SHA-256 in `release/checksums.txt`, committed in the repo at that tag. A binary that
doesn't match is not installed. (Without `--ref`, herdr installs the default branch, which
downloads the release its `herdr-plugin.toml` names.) To hack on the plugin from a local
checkout instead, see [Development](../development).

The install's preview lists the plugin's startup hook too: from the herdr server's next start on, it starts the bridge
with herdr ([`autostart`](../reference/config#autostart) turns that off). Until then, start it as in the
[Quick start](./start#starting).

## Updating {#updating}


Stop the bridge, update, start it again — in that order: the update moves the plugin to a new
directory, and the new `stop` may not find a bridge the old binary started:

```bash
herdr plugin action invoke y011d4.yoicks.stop   # wait until it has finished
herdr plugin update                               # or: herdr plugin install … --ref v<new>
herdr plugin action invoke y011d4.yoicks.start
```

The Desks need nothing: the bridge's restart resumes each that ran, and the resumed session reads the new rules.

## Rolling back {#rolling-back}


To go back to an earlier release, stop the bridge, reinstall that version, start again:

```bash
herdr plugin action invoke y011d4.yoicks.stop   # wait until it has finished
herdr plugin uninstall y011d4.yoicks            # keeps the token, config and orchestrator dirs
herdr plugin install y011d4/herdr-yoicks --ref v<earlier version>
herdr plugin action invoke y011d4.yoicks.start
```

A linked checkout (see [Development](../development)) rolls back with
`sh scripts/redeploy.sh <commit>` instead.

## Uninstalling {#uninstalling}


```bash
herdr plugin action invoke y011d4.yoicks.stop
herdr plugin config-dir y011d4.yoicks            # note the config dir before uninstalling
herdr plugin uninstall y011d4.yoicks
```

`herdr plugin uninstall` leaves files behind. Delete what you no longer want:

- the installed checkout: `~/.config/herdr/plugins/github-installations/y011d4.yoicks-*`
  (older herdr: `~/.config/herdr/plugins/github/y011d4.yoicks-*`)
- the state dir, `~/.local/state/herdr/plugins/y011d4.yoicks` (under `$XDG_STATE_HOME` when
  set): the access token, `bridge.log`, `pane-profiles.json`
- the config dir printed above (`config.json`)
- `~/.local/share/herdr-yoicks` (under `$XDG_DATA_HOME` when set): the Desks' directories, `desks/` (their
  settings and env, to-dos and sessions, and your own `local.md` files) and the Desks taken out (`removed/`)
