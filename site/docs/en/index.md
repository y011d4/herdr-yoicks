# What is yoicks

*Yoicks! And away.*

yoicks is a [herdr](https://herdr.dev) plugin for running many coding agents at once through one of them. You
hand the work to an **orchestrator**, a Claude Code agent you talk to on its **Home**, and it does the rest in
parallel:

- **It starts the workers.** One per task (its `agent_start` tool), each in a new herdr tab; one that changes code
  alongside others in the same repository gets its own git worktree next to it (`<repo>-wt-<branch>`). When a worker exits, the bridge closes the tab
  it opened; a worker in a worktree keeps its tab until its branch is merged and `worktree_remove` takes
  the worktree, the tab and the branch away.
- **It follows them.** A worker that finishes or stops for an answer wakes the orchestrator, which reads the
  result and gives the next task, or tells you what the worker is waiting for (you answer in that worker's pane).
- **It brings you only what needs you.** The Home's **Needs you** lists its account's blocked agents and its own
  question. The orchestrator also keeps a [to-do list](./guide/home) of what only you can do (a PR to
  merge, a login, a decision), each reminded once when it comes due.
- **It goes on after a merge.** With `pr_watch` ([configuration](./reference/config)), the orchestrator
  learns that a PR on its to-do list was merged, deploys if its own rules allow a deploy there, and cleans up the
  worker.
- **It stays in its account.** An orchestrator sees and drives only the agents of its own Claude account, so a
  work Home and a personal one stay apart ([Orchestrators](./guide/orchestrators)).

## In your hand {#in-your-hand}

The plugin runs a small local bridge server (a Go binary) that serves a mobile-first PWA, so all of it is on your
phone or a PC's browser:

- No accounts, no cloud, no third-party services. Everything stays on your machine;
  remote access is your choice of transport — a reverse proxy, a tunnel, or a VPN.

```
Android (Chrome / installed PWA)
   │  HTTPS via a reverse proxy, tunnel, or VPN (see "Exposing the bridge")
   ▼
bridge server (this plugin, binds 127.0.0.1:8390)
   │  ndjson over the herdr unix socket
   ▼
herdr server
```
