# API (for scripting)

Every route below and the WebSocket need the bridge's token, the one in the connect URL ([Security
model](./security)): as `Authorization: Bearer <token>` (the WebSocket, which a browser can't give that header: as
the subprotocol `yoicks.token.<token>`, offered beside `yoicks`, the one the bridge answers with). A
`?token=<token>` in the URL isn't read: access logs keep URLs. Without the token the answer is a 401; `GET /healthz` is the only open route. A page a Desk linked, `GET /page/<id>` (its latest version, sent with links to its other versions, if it has any, added at its end), an older version of it, `GET /page/<id>/<n>`, and `GET /page/open?u=<address>`, which shows where a link of a page with a script leads, take a cookie instead, which `GET /api/state` sets (404 without it: [HTML pages](./security#pages)). Bodies are JSON. An error answers its HTTP status with
`{"error": {"code", "message"}}`, the codes (`conflict`, `invalid_params`…) as each route lists them. Samples of the JSON, written
from the bridge's code by its tests, are in the repository's `testdata/contract/`.

## State {#state}

- `GET /api/state` — normalized workspaces/tabs/panes/agents tree, plus `orchestrators`
  (`[{ name, label, color, paneId, agents, headless, todos, schedules, activity, pages }]` in config order; `color` its color in the app, its `desk.json`'s as it is now (read each minute and after a save), `""` for none; `paneId` is `"hl:<name>"` while the
  bridge's `claude -p` for it runs, else `null`; `agents` the agent panes of the Claude account it runs under, never
  `null`; `headless` its state, never `null` (a stopped one's too): `{ status: stopped|idle|working|blocked|done|error, completionSeq, pending: { id, questions, permission? } | null, deferred: [{ id, questions }],
  usage: { fiveHour, sevenDay: { utilization (0–1), resetsAt (ms) } | null, scoped: [{ name, utilization, resetsAt }] | null, contextPct | null, at } | null,
  warnings: [{ kind, message, since, actions: (interrupt|clear)[] }], model, activeModel, models: [{ value, displayName, description, resolvedModel }],
  compact: { state: running|done|failed, from, to, error } | null, compactions: [{ id, from, to, auto }], rulesStale, queued, outbox: [{ id, text, images, at, state: queued|taken|undelivered }] }`;
  `status` `error` is a Desk that an error keeps from running (`paneId` `null`), or, with its `paneId`, one whose last
  turn failed (its `turn_failed` warning says why) and that runs on: its next message starts a turn as ever; `completionSeq` counts the
  turns that ended well, no failed or interrupted one; `compact` is its last compaction (the Desk's, a typed `/compact`, or Claude Code's own near the
  limit) until the next turn ends: `from` and `to` the context before and after, percent of the window (`null` while
  unknown), `error` why it failed (`""` when it didn't); `compactions` what its session's compactions did to its context, oldest first, the last 20, saved with the session (Clear empties it): `id` the uuid of the transcript line that marks one (its compact boundary; the transcript's `user` item `[yoicks] compacted` there has it as its `id`), `from` and `to` as `compact`'s, set once Claude Code has said the context it left, `auto` true for one the bridge ran itself past the Desk's `auto_compact` ([Compacting early](../guide/desk#auto-compact)); `models` is Claude Code's `/model` list without its `default` (whose model, if nothing else
  offers it, stays as its id), `[]` until a child of this bridge has given it; `model` the one chosen here, `""` for none; `activeModel` the model in effect, Claude Code's id, `""`
  until known: with none chosen, a resumed session keeps the model it last ran on; `rulesStale` is `true` while its child runs on a
  `local.md` from before the file changed, until `reload` or its next start; `queued` counts the wake-ups (a worker's news, a
  schedule's, a to-do ticked off) its running child hasn't been given yet, `0` while none runs: each goes 3 s after the
  first, so `scripts/redeploy.sh` stops the bridge only while there are none; `outbox` the user's messages its
  transcript may not show yet, in the order sent: each from its write (`id` the uuid it was written with, `images` how
  many it carries, `at` ms) until 10 s after Claude Code is done with it, `queued` while Claude Code holds it behind
  the turn running, `taken` once taken in (its transcript's `user` item then has its `id`, of several joined into one the last's), `undelivered` when its child
  ended before taking it in, or an interrupt overtook it before its turn began without giving it back: kept until
  `undelivered` resends or dismisses it), `todos` the user's
  to-do list on its Desk (`[{ id, text, agent, url, due, createdAt, note, topic, source }]`, oldest first, never `null`: what its
  orchestrator wrote down for the user to do; `agent` a worker's herdr name, `url` an http(s) link, `due` ms, `note` why
  it is there (a line or two), `topic` the slug of the topic of the work it belongs to, each `null` when not
  given; `source` the tool_use id of the `todo` call that added it,
  `null` for an item from before it was kept: the chat finds the post it came from by it), `schedules` its [schedules](../guide/schedules)' state, in `config.json`'s order (`[{ id, enabled, nextAt, last }]`, never
  `null`: `enabled` is `config.json`'s, `nextAt` is when it runs next, in ms, in the past while it is due and waits (its Desk stopped, the hourly
  limit), `null` when it doesn't (off, a problem, a wake-up on its way); `last` what it did last, `{ at, ok, text }`, `ok`
  `false` for a failure, `null` before its first look; what each schedule is comes from `GET /api/config`), `activity` where
  its [activity log](#desk-lists) is (`{ last, seen, seenAt, read }`: `last` its newest event's id, `0` before the first, which the
  app reads the log again by; `seen` the newest the user has seen, on any device, and `seenAt` when, in ms, `null` for never; `read` the last of its
  chat's posts the user has read, `{ at, n }`: its time in ms and its number among the posts of that time, from 1, absent for never), `pages` a number that moves as one of its HTML pages is made, updated or
  deleted: the app then reads [their list](#desk-lists) again)
  and `claudeCheck`, the last Claude Code check
  (`{ at (ms), version, ok, failed: [items] }`, `null` when none has run), and `purposes` (`{ <paneId>: <one line> }`,
  never `null`: what each worker is for, as an orchestrator's `agent_start` or `agent_prompt` gave it; the
  app shows it under the agent's name, and it goes once the agent is gone), and `models` (`{ <paneId>: <model id> }`, never `null`: each Claude agent's model, as Claude Code names it, from its
  transcript's last reply, looked at again each minute, so a `/model` switch shows from its next reply on; none for an agent with
  no reply yet. A Codex agent's is the model it was started on: its `-m`/`--model`, else the `model` of its Codex home's
  `config.toml` (herdr ties a Codex pane to no session, so a `/model` switch there doesn't show); none when neither says,
  nor where a profile (`-p`, `-c profile=…`, a top-level `profile`) or `-c model=…` may choose another.
  The app shows it in place of the agent's kind), and `version`, this bridge's release (`dev` for
  a source build; Settings → App version shows it), and `configStale`, the `config.json` keys whose value in the file isn't the one
  the bridge runs on (it reads the file at its start; looked at each minute and on each `GET /api/config`; `[]` for none), and `crit`, whether [crit](../guide/app#crit) is on the bridge's `PATH` (agents' and PRs' **Review diff**), and `critReviews`, the reviews in crit: those running, then those finished that no one could take (`[{ id, paneId, url, desk, undelivered }]`, never `null`: `paneId` an agent's, `url` a PR's, `desk` its Desk, `undelivered` the message no one took, else `null`). Each agent's `completionSeq` is herdr's
  `completion_seq` (which completion its idle/done status is; `null` until fetched), and its
  `stateChangeSeq` is herdr's `state_change_seq` (herdr's order of status changes, which the app
  lists by; `null` until fetched), and its `herdrName` herdr's name for it (`agent.start`'s, as
  `yoicks agent` and an orchestrator's `[yoicks]` notices name it; `null` until fetched)

## WebSocket {#ws}

- `WS /ws` (subprotocols `yoicks`, `yoicks.token.<token>`) — `{"type":"state"}` snapshots and `{"type":"agent_status"}`
  transitions, and `{"type":"orchestrator_alert","name","kind","message"}` for an
  orchestrator's new warning (once per session and kind, but `turn_failed` again once a turn has ended well since, and never for `worker_version`, its workers on a Claude Code
  version outside the supported list, which is only shown; also to ntfy when `notify_url` is set; `name` `""`
  with `kind` `"canary"`: a failed Claude Code check, once; `kind` `"todo"`: to-do items come due, each
  once, once its orchestrator has checked it (else after about 5 minutes; a stopped one's at once), their text as `message`, one alert per Desk; `kind` `"schedule"`: a schedule's check failed, once per
  failure a day, or it is held as it woke its Desk 20 times in the last hour, once an hour at most, `message` naming the
  schedule and why). An
  orchestrator's working → done and → blocked come as `agent_status` with `paneId: "hl:<name>"`
  and its label as `workspaceLabel`, a question's → blocked after the State that has the question. `{"type":"watch_transcript","paneId":…}` starts a live tail that
  pushes `{"type":"transcript_items",…}` (`reset` rebuilds, else appends);
  `{"type":"unwatch_transcript"}` stops it (mirrors `watch_pane`/`pane_output`).

## Panes and agents {#panes}

- `GET /api/panes/:paneId/read?source=visible|recent&lines=N&format=text|ansi` — `visible` is the
  pane's live screen: the bridge reads the bottom screen (herdr's `detection` for text, `recent`
  one viewport tall for ANSI), since herdr's own `visible` follows the desktop's view, which may be
  scrolled up
- `GET /api/panes/:paneId/transcript` — Claude Code chat view: the pane's JSONL
  session transcript as normalized `items` (`user`/`assistant`/`thinking`/
  `tool_use`/`tool_result`; a `user` item with images has `images`, as data: URLs, and one with its line's uuid `id`:
  an orchestrator's `headless.outbox` entry's; an `assistant` item the model's safeguards stopped has `refused: true`, its
  text Claude Code's words for it) plus `sessionId` and a byte `cursor`. Returns
  `{"available": false}` when the pane isn't a claude session or its transcript
  isn't on this host. Add `?session=<id>&after=<cursor>` to fetch only items past
  the cursor for that session (incremental polling).
- `POST /api/panes/:paneId/input` `{"text": "ls", "enter": true}` or `{"keys": ["ctrl+c"]}`
  — add `"clear": true` to wipe the pane's composer (repeated Ctrl+U) before the
  text lands, so a message composed here submits alone instead of being appended
  to a draft already typed straight into the pane
- `GET /api/panes/:paneId/question` — the question a blocked Claude Code pane waits on, whole, from its
  transcript: `{"id", "questions"}`, `id` its AskUserQuestion's tool_use id, each question with its `question`,
  `header`, `multiSelect` and `options` (`label`, `description`, and `preview` when it has one: text as the model
  wrote it, to show as text). `{"id": ""}` while the pane isn't blocked, or when its transcript has no unanswered
  AskUserQuestion or isn't on this host (a permission prompt, a Codex pane: read its screen instead)
- `POST /api/panes/:paneId/answer` — answers the pane's dialog with its keys, as you would on the PC: each key goes
  only after a read of the screen shows what it is for, and the next only once the screen has moved on. The body is
  one of:
  - `{"id", "answers": [{"pick": ["main"], "text": "…", "notes": "…"}]}` — one answer per question, in order: `pick`
    the options' labels (one on a single-select question), `text` what goes into Type something, `notes` the notes
    on a choice with a preview (only on a question with previews); `text` and `notes` are made one line
  - `{"id", "chat": "…"}` — Chat about this: the questions are refused, and once the agent's turn has ended `chat`
    is sent to it as a message
  - `{"prompt", "press", "text"}` — a prompt read off the screen (a permission): `press` its digit, sent only while
    the screen still shows `prompt` (the prompt's identity, as the web computes it); `text`, optional, is sent as a
    message once the agent's turn has ended (Claude Code's **No** ends it)

  A screen that isn't what the answer expects (the PC answered first, another question came, a key the dialog
  didn't show within 2 s) stops it: 409 `question_changed` with `step`, the question it stopped at (the number of
  questions: the review). 409 `answer_in_progress` while another answer is being typed into the pane (and so
  are `/input` and `/scroll` then); 409 `account_unknown` when a message has to go and the pane's Claude account can't be told (a message
  goes only to an agent of the account the pane had when the answer began); 502 `not_delivered` when the keys went
  but the message didn't reach the agent (its turn didn't end within 2 minutes, or it asked another question instead)
- `POST /api/agents/:target/send` `{"text": "continue"}` — submit a prompt to a ready agent (herdr
  `agent.prompt`; `text` must be non-empty)
- `POST /api/panes/:paneId/scroll` `{"direction": "up", "steps": 3}` — SGR wheel events for full-screen apps
- `POST /api/panes/:paneId/focus` — herdr's `pane.focus`: herdr on the PC switches to the pane's workspace, tab and
  pane (the web's **Open in herdr**, in a pane's ⋮ on a PC's browser only)
- `POST /api/agents` `{"profile": "claude", "cwd": "/path", "name": "review", "task": "…", "workspace": "w7"}`
  — start a new agent from a named [launch profile](./config) (a caller names a profile, never a raw command; the
  profiles are `config.json`'s, which `PATCH /api/config` can change). Only `profile` is required; returns `{"paneId", "name", "agent"}`
  (plus `"taskDelivered"` when `task` was given — the response then waits, up to 30s, for the agent to
  become ready for it, and up to 8s more for it to start on it: true only once it works on it. One that
  doesn't, its Enter dropped, gets Enter again for up to 20s; still idle, it is false and its input box
  is cleared). The agent opens in a new tab (labelled with its name) at `cwd`; pass
  `"workspace"` to put that tab in a specific workspace (else the active one). `name` is fitted to
  herdr's agent-name rule (lowercased, a-z/0-9/`-`/`_`, max 32). Pass a `"worktree": {"repo", "branch", "base"}` object
  instead of `cwd` to **create a worktree and launch the agent in its root pane atomically** — the worktree is
  rolled back if the agent fails to start. The new pane appears in `/api/state` a moment later.
  New worktrees go **next to their repo**, as `<repo>-wt-<branch>` (a blank branch gets a generated
  `worktree/…` name), not into herdr's worktrees dir, so whatever covers the repo from a parent dir — a
  direnv `.envrc` per org dir that picks the Claude account, say — covers the checkout too.
- `POST /api/agents/:target/clear` — start a fresh replacement agent (same profile + cwd, Claude account and Codex home) and close
  the old pane; the pane id changes, so the client re-follows the new pane
- `POST /api/panes/:paneId/rename` `{"name": "worker-2"}` — rename the agent running in the pane
- `DELETE /api/panes/:paneId` — stop an agent by closing its pane

## crit reviews {#crit}

- `POST /api/crit` `{"paneId": "…"}` or `{"desk": "<name>", "url": "https://github.com/<owner>/<repo>/pull/<n>"}` — a
  [diff review in crit](../guide/app#crit), when it is on the bridge's `PATH` (else 404 `crit_missing`): `crit --no-open`
  in the agent's checkout, or for a PR the same in a checkout of its branch open in herdr (gh says which), else in a
  worktree of the bridge's next to a checkout of the PR's repository open in herdr (`<repo>-wt-review-<n>`, detached at
  the branch's latest commit and moved there again before each round and as its comments change; 404 `no_checkout`
  without such a checkout), or the review already running for the same. Answers `{"id", "open"}` once crit listens:
  `open` is `/crit/<id>/?code=<one-time>`, for a tab, which trades the code (once, within two minutes) for a cookie for that path
  alone and is sent on to `/crit/<id>/` (the same link loaded again where it was traded, with that cookie, goes there too). 400 `not_a_repo`; 409 `review_open` (the checkout is in review for another agent or item); 403 `account_unknown` or `account_mismatch` (a directory of another
  Claude account); 502 `crit_failed`, with crit's last line. `/crit/<id>/…` is crit's page and its API, proxied: for that
  cookie only (not the bearer token), 404 without it or once the review has ended; crit's `/api/share*` and `/api/auth/*`
  are refused (403)
- `DELETE /api/crit/<id>` — Stop a review running (nothing is sent: it wasn't finished), or Dismiss one finished that no
  one could take; 404 for neither. At **Finish Review** with comments open the bridge reads them (`crit comments
  --json`) and sends them, with their files, lines, ids and replies and how to answer them in crit (`crit comment
  --session <its session> --reply-to <id>`), to the agent the review was started on (a PR's: the worker its to-do item
  names, else its Desk while it runs); never to GitHub. crit's daemon stays: once that agent's turn has ended (a Desk's,
  or no one's: at once) the bridge runs crit's next round (`crit --session <its session>`) in the same page. An
  **Approve** ends the review

## Desks {#desks}

- `POST /api/orchestrators/:name/start` — start a configured orchestrator (its directory and `env`
  come from the config; the request names it only) as the bridge's child, resuming its session, after checking
  it stays on the Claude subscription (409 otherwise; not for one with [`"billing": "any"`](./config#desk-run)), and return `{"paneId": "hl:<name>", "name"}`. 409 when it
  already runs, or when an agent in a herdr pane runs in its directory.
- `POST /api/orchestrators/:name/send` `{"text": "…"}`, `…/interrupt`, `…/clear` and `…/stop` — for an
  orchestrator: send a message (also while it works) and interrupt its turn, both 409 when it
  isn't running; clear starts it in a fresh session (returning `{"paneId", "name"}` like start), running
  or not, and with `{"handover": true}` hands its workers and latest topics over to it ([Clear](../guide/desk#clear)); stop ends it, and succeeds when it is already stopped. While a question is
  pending (or on its way, not pending yet), a send must name it (`"question": "<its id>"`: the web UI's Chat about this), else it is refused
  unwritten (409 `question_pending`; the web UI keeps it as the draft). A send naming it is about it, not an answer: it is written, then the
  question is refused as `answer`'s `chat` refuses it, with the send's `"answers"` (the panel's so far), if any. A send may
  carry `"images": [{"mediaType": "image/jpeg", "data": "<base64>"}]` (JPEG, PNG or GIF that decode
  whole, at most 4, 2000 px a side and 1 MiB in all; `text` may then be empty), written as image
  blocks before the text; 400 otherwise. The web UI's + and paste
  attach them, scaled and recompressed to JPEG. An interrupt answers `{"ok": true, "restore": {"text", "images"?}}`
  when the user's last message went into the turn it stops (the message that began
  the turn, or one written into it) or still waits: that message as it was sent, given once, which the web UI puts back into the
  composer; without `restore` otherwise (the turn had ended, or nothing of the user's went into it: one a `[yoicks]` wake-up began, say). One that still waits
  (`queued`) never reaches the orchestrator then. With `{"message": "<its outbox id>"}` it takes back that one while it waits, and stops
  nothing; with `{"unanswered": true}` the last one while it waits, else its turn, only while that has said nothing and used no tool. An orchestrator has no herdr pane: `/api/panes/hl:<name>/…` and
  `/api/agents/hl:<name>/…` answer 404, except `GET /api/panes/hl:<name>/transcript`.
- `POST /api/orchestrators/:name/answer` `{"id": "…", "answers": {"<question>": "<label>"}}` or
  `{"id": "…", "deny": "<message>"}` or `{"id": "…", "chat": true, "answers"?: {…}}` — answer (or refuse) the
  orchestrator's pending question (`headless.pending`, its AskUserQuestion): a multiSelect's labels
  joined by `", "`, free text allowed (Claude Code's "Type something."); `chat` is Claude Code's "Chat about
  this": refused with its words, which list the questions and the answers given so far; 409 when that id
  isn't the one pending. With `permission` true the question is a use of one of the Desk's [own tools](./config#desk-run): its
  `header` the tool, its text all of the input ([how it is written](../guide/desk#permissions)); only the answer `Run it` runs it, `Don't run it` or any other text
  refuses it, and it can't be put off (409 `not_deferrable`).
  `{"id": "…", "defer": true}` puts the pending question off (the web UI's Answer later): its AskUserQuestion is
  refused with a message saying it is deferred, so the turn goes on without the answer, and the question moves to
  `headless.deferred` (oldest first; kept across Stop and restarts, dropped by clear and by a start on another Claude account). The bridge does the same by
  itself when a wake-up finds a question that has been open for a minute or more. For an id in `headless.deferred`, `answers`
  sends them as a user message (per question `> Question: <question>`, a blank line, the answer; refused as a send
  is: 409 `question_pending` while another question is open, `not_running` when stopped, and the question then
  stays), and `{"id": "…", "dismiss": true}` drops it and wakes the orchestrator with `[yoicks] deferred question
  dismissed by the user, no answer will come: <question>`.
- `POST /api/orchestrators/:name/model` `{"model": "<value>"}` — set an orchestrator's model to one of
  `headless.models` (400 for another): a running one switches in place (Claude Code's `set_model`, from its next
  turn), 409 while a turn runs, 504 when Claude Code hasn't answered within 10 s (kept once it does); a stopped one
  starts on it. Kept across restarts and Clear (`--model` at each start).
- `POST /api/orchestrators/:name/compact` `{"focus"?: "<what the summary should keep>"}` — compact an
  orchestrator's conversation in place (Claude Code's `/compact`, the focus on one line, at most 2000 bytes): the session goes
  on from the summary; `headless.compact` follows it. Between turns only: 409 `busy` while a turn runs or a question waits,
  409 `not_running` when stopped. It counts no completion.
- `POST /api/orchestrators/:name/reload` — start a running orchestrator again on the same session, so that it reads its
  rules (`local.md`) as they are now; its conversation and the workers it follows go on. Between turns only: 409 `busy`
  while a turn runs or a question waits. Asked for within half a second of its last output, it waits that out first (a
  message queued behind a turn starts right as that turn ends), and anything it says during that wait is a 409 `busy`
  too, to be asked again in a moment. 409 `not_running` when stopped.
- `POST /api/orchestrators/:name/undelivered` `{"id": "…", "resend": true}` or `{"id": "…", "dismiss": true}` — a message
  of `headless.outbox` that is `undelivered`: resend it (as a send, its images too: refused as one is, and then it
  stays; once written it is a new message of the outbox) or drop it. 404 for an id that isn't an undelivered one.

## A Desk's rules, to-do list, schedules and activity {#desk-lists}

- `GET /api/orchestrators/:name/rules` — an orchestrator's rules, `{ local, rev, editable, builtin }`: `local` its
  `local.md` (`""` with `rev: ""` when there is none), `rev` the name of that content, for a save, `builtin` the bundled
  rules as it gets them (read only). `editable` is `false` when `local.md` isn't a regular file (a symbolic link, a
  directory): it is then not read (`local` and `rev` are `""`), nor is what a link points at.
- `PUT /api/orchestrators/:name/rules` `{"text": "…", "baseRev": "<rev>"}` — save its `local.md` and return
  `{"ok": true, "rev": "<the new rev>"}`. The text is UTF-8 without a NUL (400 otherwise); `\r\n` becomes `\n`, a text that
  isn't empty and doesn't end in a newline gets one, and the result is at most 64 KB. Only while the file still has
  `baseRev`, looked at right before it is replaced (an edit by another program between that look and the replacement
  isn't seen): otherwise 409 `conflict` with `local` and `rev` as they are now, and nothing is written. 409
  `not_editable` for a `local.md` that isn't a regular file. What a save replaces is kept under `backups/local.md/` in its Desk's directory. The request names an
  orchestrator, never a path: no other file can be read or written this way.
- `DELETE /api/orchestrators/:name/todos/:id` — tick an item of that Desk's to-do list off; a running
  Desk is woken with `[yoicks] to-do done by the user: <text> (<agent>, <url>)` (several within
  3 s in one message; a stopped one is never told). With `?dismiss=1` it is dismissed instead, off the
  list undone: the line is `[yoicks] to-do dismissed by the user: <text> (<agent>, <url>)`, from which
  the orchestrator takes no next step (any other `dismiss` is a 400). 404 when there is no such item
  (already ticked off or dismissed, or done by its orchestrator).
- `PATCH /api/orchestrators/:name/todos/:id` `{"due": 1795910400000}` — snooze an item: its `due` becomes that time
  (ms, ahead, at most a year away; else a 400), so it waits under Later, out of the needs-you count, and comes due
  again then (checked by its orchestrator, then reminded once). Its orchestrator isn't told (the list it reads shows the due). 404 when there is no such item.
- `POST /api/orchestrators/:name/schedules/:id/run` — run a schedule now (the app's **Run now**): as `config.json` has it,
  not waiting for its time or the hourly limit, and answer once it has run: `{"ok": true, "result": { at, ok, text }}`
  (what it did: a failure, nothing sent as its check gave nothing, or a wake-up on its way, with all its check gives now,
  new or not, a first look's too). 409 `not_running` while its
  Desk isn't running, `off` for one turned off, `problem` for one the bridge can't run, `approval` for one whose command waits for the
  user's approval, `pending` while its last run's wake-up is on its way, `busy` while its last run is still going (its check runs), `config_unreadable` for a file that
  isn't a JSON object; 404 for no such Desk or schedule.
- `GET /api/orchestrators/:name/activity` — the Desk's activity log, which its topics list reads (what moved since the user last looked): `{ events: [{ id, at, kind,
  text, agent, url, detail, due, count, since, notice, toolUse, topic }], more }`, newest first, 100 at most (`more`: older ones are
  there, which `?before=<the last one's id>` reads; a `before` that isn't a number is a 400). The bridge notes each where it
  happens, much of it nothing the chat shows, and keeps them in its Desk's `state/activity.json`, the last 500 within 7
  days. `id` is the Desk's own count (a later event has a higher one), `at` ms; `agent` is the worker it is about (its
  herdr name), `url` its link, `notice` the `[yoicks]` line the Desk was woken with for it (its chat shows it), `toolUse`
  the tool_use id of the Desk's call it came from (its chat's post after that call), `topic` the slug of the topic it
  belongs to, each `null` where it has none, as `detail`, `due` and `since`; `count` is 1 but for `schedule_quiet`. An
  event about a worker with no topic of its own has the one a topic line of the Desk's posts last put that worker under
  by then, as several may name it (none by then: the first after; from its `worker_started` on, the next line's). By `kind`:
  - `deployed`, `restarted`: the bridge started, on another build than the last start or on the same one; `text` the web's
    BUILD (Settings → App version's, `dev` for none), `detail` the bridge's version and, for a source build, its commit.
  - `worker_started` (its `agent_start`; `text` its purpose, else its task's first line), `worker_status` (`text` `done`,
    `idle` or `blocked`: a worker the Desk watches, with `notice`, `detail` `task not sent` for one whose first task never
    went; or another agent of its account gone `blocked`, without), `worker_ended` (a named agent of its account whose agent
    or pane went), `worker_answered` (the user answered its question or prompt from the app: `text` the question, `detail`
    the answer), `worktree_removed` (`text` its path, `agent` a worker the Desk watched in it), `report` (a post of the Desk's
    whose topic line has a summary: `text` the summary, `topic` its topic, `agent` its first worker (none for a plan),
    `detail` the workers it names when several, `url` the post's first github.com PR; an older thread line has its worker's `topic`).
  - `todo_added`, `todo_cleared` (the Desk added an item, or marked it done; `toolUse`), `todo_done`, `todo_dismissed` (the
    user did, with `notice` once the Desk was told), `todo_snoozed` (`due` its new due), `pr_merged`, `pr_closed` (an item
    come due taken off as its PR was merged or closed); `text`, `agent`, `url` and `topic` the item's.
  - `schedule_woke` (`detail` what it found, `notice` its wake-up's first line), `schedule_quiet` (a run that found
    nothing: such runs of one schedule with only such runs between them are one event, `count` of them since `since`,
    counted on it in place, its `id` kept and `last` left as it is),
    `schedule_failed` (`detail` why; once a day per failure, as its alert); `text` the schedule's label.
  - `question_asked`, `question_answered` (`detail` the answers), `question_deferred`, `question_dismissed`: the Desk's own
    question (AskUserQuestion); `text` its questions, `toolUse` its call's.
  - `auto_compact`: the bridge wrote `/compact` to the Desk early ([Compacting early](../guide/desk#auto-compact): the chat's divider says how it went); `text` its
    context then (`<n> tokens`), `detail` the threshold (`past <n>`).
- `GET /api/orchestrators/:name/topics` — the topics of the Desk's whole transcript, which its topics list shows with
  those of its chat (the chat has only the transcript's latest part): `{ topics: [{ slug, summary, last, workers, parent }] }`,
  the first to come first, from the topic lines of the Desk's posts (a subagent's are not its own; its hidden lines alone, without a
  summary, which the chat doesn't show, are not read). `summary` is the
  latest one given (`""` for none), `last` the time of its last post (ms, `null` for none known), `workers` those its
  lines name, the first named first, `parent` the slug its posts last named in a [parent line](../guide/desk#topics) (`""`
  for none), as written: it may be the topic itself, a branch, or one not listed. The bridge reads the transcript whole once (after its start, and a Clear's new
  transcript), then only what was added since. Empty for a Desk with no transcript yet.
- `GET /api/orchestrators/:name/topics/:slug[,:slug…]` — the posts of that topic, or of all those named (a topic and its
  branches), `{ items: [{ kind: "assistant", text, sidechain, ts }] }`, in the order they were posted: each post as the
  chat shows the Desk's own (its topic line first), those of their newest 300 messages together. A topic it doesn't have
  adds none.
- `GET /api/orchestrators/:name/pages` — the Desk's [HTML pages](../guide/desk#pages), the last updated first, but those
  past their 30 days: `{ pages: [{ id, title, at, until, versions: [{ n, at }] }] }`, `at` the last update and `until` when
  it goes, in ms; `/page/<id>` opens one. `versions` are the latest first; `/page/<id>/<n>` opens an older one.
- `DELETE /api/orchestrators/:name/pages/:id` — deletes that page of the Desk's, every version, for good:
  `{ "ok": true }`, for one that isn't there too. 404 for an `id` that isn't 32 hex digits. 500 `failed`: its file can't be deleted.
- `POST /api/orchestrators/:name/activity/seen` `{"id": 12}` — the user has seen the Desk's events up to that one: the
  State's `activity.seen` becomes it (never an earlier one, never past `last`) and `seenAt` now. 400 for an `id` that
  isn't a whole number from 1. Or `{"read": {"at": 1795478403000, "n": 2}}`: the user has read the Desk's chat up to
  that post, and `activity.read` becomes it (never an earlier one). 400 unless both are whole numbers from 1.

## Configuration and the bridge {#config}

- `GET /api/config` — what `config.json` and the Desks' directories say (each Desk as its `desk.json` and [`env.json`](./config#env-json) give it, in `desk_order`), for Settings and a Desk's settings: `{ rev, problem, restartNeeded, listen: { host, port, hostFrom,
  portFrom }, publicUrl, notifyUrl, canary, orchestrators: [{ name, label, claudeConfigDir, codexHome, otherEnv,
  problem, schedules, repos, autoCompact, color, templates }], launchProfiles: [{ name, argv, builtin }], timezone, home }`. The values are the file's, not the running bridge's:
  `restartNeeded` (the State's `configStale`) names the keys where the two differ. `listen` is what the bridge listens
  on now, each from `env`, `config` or `default`. Two things never leave the bridge: `notify_url` (`notifyUrl` is `null`
  or `{ origin }`, its scheme and host) and the value of an `env` variable other than `CLAUDE_CONFIG_DIR` and `CODEX_HOME`
  (`otherEnv` has the names). `problem` says why the file can't be edited from the app (`""`: it can), an
  orchestrator's `problem` what its Start would refuse or what looks wrong. An orchestrator's `templates` are the
  bridge's built-in schedules to start from, filled for it (`[{ key, label, about, fields }]`, `fields` as a schedule's, its
  `id` `""` where the orchestrator has one of that id already). An orchestrator's `schedules` are its
  [schedules](../guide/schedules) as the app edits them, `[{ id, label, enabled, at, every, days, between, tz, command, wakeOn,
  prompt, problem, pending }]` (`at` `""` for an `every` one, `every` `0` for an `at` one, `between` `null` for all day, `days` `[]`
  for every day, `problem` why it doesn't run, `""` when it does; `pending`, only while its `command` waits for the
  user's approval, a Desk having set it, that command's SHA-256 in hex: it runs nothing until then); `timezone` is the PC's, which a schedule without `tz`
  runs on. Its `repos` are its repositories as the bridge reads them: absolute paths (a leading `~` expanded), each once;
  its `autoCompact` its `auto_compact` as read (tokens, `0` off), its `color` its `color` (`""`: none); `home` is the bridge's home dir, from which the app shows a path
  as `~/…`.
- `PATCH /api/config` `{"baseRev": "<rev>", "canary"?: bool, "publicUrl"?: string, "orchestrators"?:
  [{"name", "label", "claudeConfigDir", "codexHome", "env"?: {"<NAME>": "<value>" | null}, "repos"?: ["<path>", …], "autoCompact"?: <tokens>, "color"?: "<color>"}], "launchProfiles"?: {"<name>": ["<argv>", …] | null}}`
  — save into `config.json` (their order as `desk_order`) and each Desk's directory: its `desk.json`, its env into its `env.json`
  and return `{"ok": true, "rev": "<the new rev>", "restartNeeded": [...]}`. A key left out stays as it is, and no other
  key can be set (400): not `host`, `port` or `notify_url`. `publicUrl` is an http(s) address with no
  user, `?` or `#` in it (`""`: none). `orchestrators` is every Desk, in order: an entry of that name keeps what else it
  has in its files (keys the form doesn't know, the `env` variables not named), a new name gets a directory of its own, and one left out is taken
  out: [its directory](./files#desk-dirs) moves to `removed/` first (409 `running` while it runs, and nothing is written when it can't be moved); a name taken out since the bridge's start can't come back before its restart (409 `restart_first`), nor a new one whose directory is there and isn't a Desk's (409 `exists`); a path is `""` (unset) or starts with `/` or `~/`. An entry's `env` is
  the changes to its other variables: a value sets or replaces one, `null` takes one out, and one not named stays. Its
  `repos` are all of its repositories, in order (`[]`: none; left out, they stay as they are), at most 30, each starting
  with `/` or `~/` (one already naming the same directory stays as the file writes it); no restart is needed for them.
  Its `autoCompact` is `0` (off) or a whole number from 50000 (left out, or what the bridge reads already, it stays as
  written; 150000 takes the key out), in effect at once. Its `color` is `""` (none: the key taken out) or one of `red`, `orange`,
  `lime`, `green`, `cyan`, `blue`, `violet`, `pink` (any other is a 400; left out, it stays as it is), in the State at once. A
  value goes in and never comes back (no answer has it); setting a variable a Start would refuse (`ANTHROPIC_*`,
  `CLAUDE_CODE_USE_*`, `AWS_BEARER_TOKEN_BEDROCK`, `HOME`, `XDG_CONFIG_HOME`), one that never reaches the orchestrator
  (`TERM`, `HERDR_*`) is a 400, taking one out is not. `launchProfiles` is the changes to `launch_profiles`, by name: an
  argv sets or replaces one (what else its entry has stays), `null` takes it out of the file (a built-in one is then its
  own again), and one not named stays. No program is refused: an argv is 1 to 64 arguments on one line each, none empty,
  the first one word (the agent kind herdr starts: `claude`, `codex`…); a name is one line (the app asks
  letters, digits, `.`, `-` and `_` of a new one). 400 `invalid_params` names what is wrong (`orchestrators[1].name: …`). Only while the file still has
  `baseRev`, which covers each Desk's `desk.json` and `env.json` too, a Desk added or gone included (409 `conflict` otherwise: read the config again), and never for a file that is a symbolic link or isn't a
  JSON object (409 `not_editable`). What it replaces is kept under `backups/config.json/` in the state dir and a Desk's own `backups/` (0600), the log gets
  the keys (and the `env` variables and launch profiles by name, never a value), and herdr shows a notification naming
  them on the PC.
  `"schedules": {"desk": "<name>", "list": [ … ], "approve": {"<id>": "<hash>"}}` is one Desk's schedules, all of them in order, each as `GET` has it
  without `problem` and `pending` (one not in the list is taken out; a key of one the app doesn't know stays): a schedule the bridge
  couldn't run is a 400 (`schedules.list[0].at: …`), a Desk not in the file a 409 `not_found` (with no Desk in the file,
  `default` gets its entry). A save is effective from the next minute, no restart; the log and the PC's notification
  name the schedules by id, and say which got a new command and which were removed (never the command or the
  instruction).
  `approve` is the user's approval of commands a Desk set, by schedule: its id and its `pending` (one that names no
  command waiting in that schedule now, one changed since it was read say, is a 409 `not_found`, and nothing is saved; the same command waiting in another schedule waits on); a command left as it is keeps waiting,
  and one the app sets anew or changes never waits. Nothing but this approves one: a Desk's `schedule` tool saves a
  command it sets or changes waiting again.
- `POST /api/bridge/restart` — the bridge ends as on a stop (its orchestrators stopped, to be resumed) and runs itself
  again in the same process, taking `config.json` up; the answer comes first. 409 `config_unreadable` for a `config.json` that
  isn't a JSON object (the bridge would start on its defaults), 409 `listen_changed` when the file changes `host` or
  `port`, 409 `no_binary` when its binary is gone.
