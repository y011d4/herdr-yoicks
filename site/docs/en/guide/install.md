# Install

## Requirements {#requirements}


- [herdr](https://herdr.dev) >= 0.9.5 (see [Compatibility](#compatibility))
- Linux on amd64 or arm64. macOS (Apple silicon and Intel) is experimental.
- Claude Code (`claude`, from its native installer: see [Known limitations](../reference/troubleshooting#known-limitations)
  for npm's), logged in with a Claude subscription. The Desks run it, never on an API key unless you [say so for one](../reference/config#desk-run). The versions it is
  checked on: [Compatibility](#compatibility).
- To build it: Yoicks is pre-release, so for now you build it from source ([Setup](#setup)). That needs `git` to
  clone it, Go (the version in `go.mod`) and Node.js 26.x (`engines` in `package.json`). pnpm is optional: without
  it, the build runs the version `package.json` pins through Node.js's `npx`. Once a version is released, the install
  will download its prebuilt binary instead, with no Go or Node.js.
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


Yoicks is pre-release: no version has been released yet, so `herdr plugin install y011d4/herdr-yoicks` can't install
it, with or without `--ref`. Its build step, `scripts/plugin-build.sh release`, downloads the release binary of the
version `herdr-plugin.toml` names, which isn't published, and herdr then installs nothing.

Until the first release, install from main: clone it, build it, and link the checkout to herdr:

```bash
git clone https://github.com/y011d4/herdr-yoicks
cd herdr-yoicks
sh scripts/plugin-build.sh          # the web UI, then bin/yoicks, from this checkout
herdr plugin link "$(pwd)"
```

herdr runs the plugin from that checkout, so keep it where it is. herdr never runs a build step for a linked plugin:
`scripts/plugin-build.sh` is what builds it, each time, from the checkout as it is. It is the setup
[Development](../development) uses too.

The plugin has a startup hook: from the herdr server's next start on, it starts the bridge with herdr
([`autostart`](../reference/config#autostart) turns that off). Until then, start it as in the
[Quick start](./start#starting).

## Updating {#updating}


In the checkout, stop the bridge, pull and build, then start it again. `herdr plugin update` skips a linked plugin:

```bash
herdr plugin action invoke y011d4.yoicks.stop   # wait until it has finished
git pull
sh scripts/plugin-build.sh
herdr plugin link "$(pwd)"                        # only when herdr-plugin.toml changed: herdr keeps the manifest it read
herdr plugin action invoke y011d4.yoicks.start
```

`sh scripts/redeploy.sh main` does all of that with the bridge stopped for less time. It builds before the stop and
waits for the Desks to be free, and it deploys only a commit whose CI run passed. It needs `jq` and `curl`, and `gh`
for that CI run ([Development](../development)).

The Desks need nothing: the bridge's restart resumes each that ran, and the resumed session reads the new rules.

## Rolling back {#rolling-back}


To go back to an earlier commit, do the same with that commit checked out (`git checkout main` and `git pull` bring it
up to date again):

```bash
herdr plugin action invoke y011d4.yoicks.stop   # wait until it has finished
git checkout <commit>
sh scripts/plugin-build.sh
herdr plugin action invoke y011d4.yoicks.start
```

`sh scripts/redeploy.sh <commit>` does the same, without waiting for CI.

## Uninstalling {#uninstalling}


```bash
herdr plugin action invoke y011d4.yoicks.stop
herdr plugin config-dir y011d4.yoicks            # note the config dir before unlinking
herdr plugin unlink y011d4.yoicks
```

`herdr plugin unlink` leaves files behind. Delete what you no longer want:

- the checkout you cloned
- the state dir, `~/.local/state/herdr/plugins/y011d4.yoicks` (under `$XDG_STATE_HOME` when
  set): the access token, `bridge.log`, `pane-profiles.json`
- the config dir printed above (`config.json`)
- `~/.local/share/herdr-yoicks` (under `$XDG_DATA_HOME` when set): the Desks' directories, `desks/` (their
  settings and env, to-dos and sessions, and your own `local.md` files) and the Desks taken out (`removed/`)
