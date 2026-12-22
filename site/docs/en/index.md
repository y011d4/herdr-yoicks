# What is Yoicks

*Yoicks! And away.*

Yoicks is a [herdr](https://herdr.dev) plugin for running many coding agents at once through one of them. You
hand the work to an **orchestrator**, a Claude Code agent you talk to on its **Desk**, and it does the rest in
parallel:

- **It starts the workers.** One per task (its `agent_start` tool), each in a new herdr tab; one that changes code
  alongside others in the same repository gets its own git worktree next to it (`<repo>-wt-<branch>`). When a worker exits, the bridge closes the tab
  it opened; a worker in a worktree keeps its tab until its branch is merged and `worktree_remove` takes
  the worktree, the tab and the branch away.
- **It follows them.** A worker that finishes or stops for an answer wakes the orchestrator, which reads the
  result and gives the next task, or tells you what the worker is waiting for. You
  [answer it](./guide/desk#worker-asks) on the worker's card in the Desk's chat, or in the worker's pane.
- **It brings you only what needs you.** The Desk's **Needs you** lists its account's blocked agents and its own
  question. The orchestrator also keeps a [to-do list](./guide/desk#todos) of what only you can do (a PR to
  merge, a login, a decision), each checked again and reminded once when it comes due.
- **It goes on after a merge.** With a [schedule](./guide/schedules#todo-watch) that watches its to-do list, the
  orchestrator learns that a PR there was merged, deploys if its own rules allow a deploy there, and cleans up the
  worker; an item gone out of date (a PR no longer ready to merge, a worker that ended) it updates or takes off.
- **It stays in its account.** An orchestrator sees and drives only the agents of its own Claude account, so a
  work Desk and a personal one stay apart ([Orchestrators](./guide/orchestrators)).

## How it fits together {#in-your-hand}

The plugin runs a small local bridge server (a Go binary) on the PC, beside herdr. The bridge serves the app, a
mobile-first PWA, to your phone or a PC's browser, and runs each Desk's orchestrator as its own `claude -p`. No
accounts, no cloud, no third-party services: everything stays on your machine, and the way in from your phone is
yours to pick (a reverse proxy, a tunnel or a VPN).

```
phone or PC browser: the app (a PWA)
   │  the phone: HTTPS through a reverse proxy, a tunnel or a VPN
   │  the PC: http://127.0.0.1:8390, as it is
   ▼
bridge (yoicks, on the PC, 127.0.0.1:8390 by default) ─── each Desk's orchestrator (claude -p)
   │  herdr's unix socket
   ▼
herdr ─── the workers, each in a pane of its own
```

### Terms {#terms}

| Term | What it is |
| --- | --- |
| **bridge** | the Yoicks server on the PC: it talks to herdr through its socket, serves the app and runs the orchestrators |
| **app** | the PWA the bridge serves, for a phone or a PC's browser |
| **Desk** | where you talk to one orchestrator: a directory of its own, `desks/<name>/` (with none, one named `default`) |
| **orchestrator** | the Claude Code session behind a Desk, which the bridge runs as `claude -p`; it hands the work to workers |
| **worker** | an agent an orchestrator started for a task, in a herdr tab of its own |
| **agent** | any coding agent in a herdr pane (Claude Code, Codex…), a worker or one you started yourself |
| **account** | a Claude account, told apart by its `CLAUDE_CONFIG_DIR`: a Desk sees and drives only its own account's agents |

Start with [Install](./guide/install), then the [Quick start](./guide/start).
