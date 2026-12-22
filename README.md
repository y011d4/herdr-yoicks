<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="web/public/icons/lockup.svg">
    <img src="site/docs/public/lockup-light.svg" alt="Yoicks" width="300">
  </picture>
</p>

# herdr-yoicks

**English** | [日本語](./README.ja.md)

*Yoicks! And away.*

A [herdr](https://herdr.dev) plugin for running many coding agents at once through one of them. You hand the work
to an **orchestrator**, a Claude Code agent you talk to on its **Desk**. It starts a worker for each task (in a git
worktree of its own when several change one repository), follows them, and comes back to you only when one is done
or needs you. It also keeps a to-do list of what only you can do and, with a schedule
that watches it, goes on after a PR is merged. A small local bridge serves all of it to your phone or a PC's browser: no account, no cloud.

**Documentation: https://yoicks.y011d4.com/docs/en/** (日本語: https://yoicks.y011d4.com/docs/ja/)

<p align="center">
  <img src="site/static/screens/desk-pc.webp" width="800"
    alt="Yoicks on a PC: the Desks on a rail at the far left, beside it the Desk's column with what waits on you, the to-do list and the agents, the Desk's chat with its orchestrator in the middle, and its topics on the right">
</p>

## Install

Yoicks is pre-release: no version has been released yet, so `herdr plugin install` can't install it. Until the first
release, build it from main and link the checkout to herdr.

You need [herdr](https://herdr.dev) 0.9.5 or later on Linux (amd64 or arm64; macOS is experimental), `git`, Go and
Node.js to build it ([Install](https://yoicks.y011d4.com/docs/en/guide/install) has the versions), and a way for your
phone to reach the bridge: a reverse proxy, a tunnel or a VPN.

```bash
git clone https://github.com/y011d4/herdr-yoicks
cd herdr-yoicks
sh scripts/plugin-build.sh          # the web UI, then bin/yoicks
herdr plugin link "$(pwd)"
```

Then give your phone a way in, and write the address it will use as `public_url` in the plugin's `config.json`
(`herdr plugin config-dir y011d4.yoicks` prints its dir; see
[Exposing the bridge to your phone](https://yoicks.y011d4.com/docs/en/guide/phone)). Without it, the connect QR
uses a Tailscale address it finds, else `http://127.0.0.1:<port>`, which a phone can't open. Then start the bridge
(once: from herdr's next start on, it starts with herdr) and scan the QR:

```bash
herdr plugin action invoke y011d4.yoicks.start                      # the bridge, as a daemon
herdr plugin pane open --plugin y011d4.yoicks --entrypoint connect  # the QR code to scan with your phone
```

## Documentation

| Page | What is in it |
| --- | --- |
| [What is Yoicks](https://yoicks.y011d4.com/docs/en/) | what an orchestrator does, how the parts fit together, the terms |
| [Install](https://yoicks.y011d4.com/docs/en/guide/install) | requirements and compatibility, updating, rolling back, uninstalling |
| [Quick start](https://yoicks.y011d4.com/docs/en/guide/start) | the bridge, the app on the PC, a Desk's first task |
| [Exposing the bridge to your phone](https://yoicks.y011d4.com/docs/en/guide/phone) | a reverse proxy, a tunnel or a VPN, and HTTPS; notifications |
| [The Desk](https://yoicks.y011d4.com/docs/en/guide/desk) | the orchestrator's chat, its questions, what wakes it, its to-do list |
| [Agents and panes](https://yoicks.y011d4.com/docs/en/guide/app) | an agent's menu, the pane view's gestures, closing finished panes |
| [Orchestrators](https://yoicks.y011d4.com/docs/en/guide/orchestrators) | their directories, rules and Claude accounts |
| [Schedules](https://yoicks.y011d4.com/docs/en/guide/schedules) | waking a Desk at set times, or when a command finds something new; recipes |
| [Configuration](https://yoicks.y011d4.com/docs/en/reference/config) | where each thing is decided; every `config.json` key |
| [Files and directories](https://yoicks.y011d4.com/docs/en/reference/files) | every file Yoicks reads or writes, and who writes it |
| [The yoicks commands](https://yoicks.y011d4.com/docs/en/reference/cli) | the plugin's actions and panes; the CLI any agent can drive other agents with |
| [API](https://yoicks.y011d4.com/docs/en/reference/api) | REST and WebSocket, for scripting |
| [Security model](https://yoicks.y011d4.com/docs/en/reference/security) | the token, the bind, what goes out |
| [Troubleshooting](https://yoicks.y011d4.com/docs/en/reference/troubleshooting) | known limitations, what to check |
| [Development and releasing](https://yoicks.y011d4.com/docs/en/development) | building from source, tests, the Claude Code check, CI, releases |

The docs' sources are [`site/docs/`](site/docs/) (English and Japanese, the same pages). [`CLAUDE.md`](CLAUDE.md) is
for agents working on this repository.

## License

[MIT](LICENSE)
