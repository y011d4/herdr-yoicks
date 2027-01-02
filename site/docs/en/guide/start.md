# Quick start

From nothing running to a first task done by a worker, on the PC alone; the phone comes after. It assumes Yoicks is
[installed](./install) and Claude Code is logged in with a Claude subscription.

## 1. Start the bridge {#starting}

```bash
herdr plugin action invoke y011d4.yoicks.start
```

The action runs in the background. Once it has finished, `herdr plugin log list --plugin y011d4.yoicks` shows its
output, with the bridge's URL (never its token). To run the bridge in a pane instead, see
[Managing the bridge](../reference/cli#managing-the-bridge).

You do this once: from then on the bridge starts with herdr. Each time the herdr server starts (after a reboot, say),
the plugin's startup hook runs the same `start`, which does nothing while a bridge runs. `"autostart": false` in
`config.json` turns that off ([`autostart`](../reference/config#autostart)).

## 2. Open the app on the PC {#open}

```bash
herdr plugin pane open --plugin y011d4.yoicks --entrypoint connect
```

The pane shows a QR code (with `qrencode`) and, under it, the connect URL with the access token: your `public_url`
when set, else a Tailscale address it detects, else `http://<host>:<port>/#token=…` (`127.0.0.1:8390` unless you set
others). Open it in the PC's browser. While the bridge listens on its default `host`, `127.0.0.1`,
`http://127.0.0.1:<port>/#token=…` with the same token works on the PC whichever address the pane shows. This pane is the
only place that shows the token: `start`/`status`, the `server` pane and `bridge.log` show the URL without it. The
token lives in the state dir (`token` file, printed path in the action output).

You should see the Desk named `default`, stopped: a line on what a Desk is, and **Start**.

## 3. Start the Desk {#start-desk}

Press **Start**. The bridge starts the Desk's orchestrator on the default Claude account, as its own `claude -p`.
Once it runs, the Desk is a chat with a composer at the bottom, and its status bar shows its model and usage.

When **Start** is refused, the app says why. Most often Claude Code isn't logged in with a subscription (check with
`claude auth status`): a Desk never runs on an API key unless [its settings](../reference/config#desk-run) say so.

## 4. Give it a task {#first-task}

Write a task in the composer and send it. Name the repository, for example:

```text
In ~/src/o/r, start a worker that lists the TODO comments in the code, then tell me what it found.
```

What you should see:

- In the chat, a dim line `[yoicks] started <name> (pane …) in …`: the orchestrator started a worker. In herdr on the
  PC, the worker runs in a new tab. A click on its name in that line filters the chat to the worker's
  [topic](./desk#topics), and a second click opens the worker in herdr.
- When the worker stops at a question (Claude Code asking whether to trust a folder it hasn't opened before, say), it
  shows under **Needs you**, and a card in the chat shows what it asks: answer there
  ([A worker waiting on you](./desk#worker-asks)), or open the worker and answer in its pane. The orchestrator sends
  its task once it is ready.
- When the worker is done, a dim line `[yoicks] <name>: working → done` wakes the orchestrator, which reads the
  result and reports in the chat.
- When the orchestrator needs you to choose, an answer panel opens above the composer, or its reply explains the options ([Questions](./desk#questions)).

## Next {#next}

- [Exposing the bridge to your phone](./phone): a transport, then the same connect pane's QR on the phone.
- [Orchestrators](./orchestrators#rules): its own rules, such as the repositories it takes on and the language it
  answers in.
- [The Desk](./desk): the rest of what a Desk does.
