# web/src/desk

A Desk's screen around its chat: the topbar, the drawer of Desks (`DeskDrawer.tsx`), the rail (`Sidebar.tsx`), the
Desk's column (`DeskPanel.tsx`) and an agent's row (`AgentRow.tsx`).

- A fresh app open (empty hash) lands on a **Desk** (`#/desk/<name>`; bare `#/desk` = the one used
  last on this phone, running or not, else the first running, else the first configured). There is always one: with
  none configured the bridge's `default` (`TestNoDeskConfiguredIsTheDefaultOne`), so a first open is that Desk, stopped,
  and one that has never finished a turn (`completionSeq` 0) says what a Desk is over its Start (`#desk-what`). A State
  with no Desk at all, which no bridge sends today, is `routes.ts`'s `none`: `NoDesks` (what a Desk is, Add a Desk, ⚙ in
  reach); each State re-routes from it, so the first Desk there is opens. A stopped
  orchestrator's Desk (`StoppedDesk`, no pane) shows its account's agents and **Start** (the only
  Start); its account is its env's `CLAUDE_CONFIG_DIR`, else the default (`headlessRunner.account`). A running one's is the
  pane view of `hl:<name>` in `deskMode` (Stop leaves the Desk stopped; a Clear holds it ≤8s through the gap until its new
  child is back under the same `hl:<name>`) — on a phone its
  topbar (a stopped one's too) has at its left the Desk's square (`desk/DeskDrawer.tsx`'s `DesksButton`, the rail's
  `DeskSquare`, with a bar of the Desk's color under it (`data-desk-color`, web/CLAUDE.md's Styles): on its corner what waits on the user at the *other* Desks, each Desk's "needs you" count, `todos/Todos.tsx`'s
  `needsYou`: its account's blocked agents, its question, its questions put off, its to-do items due now), then its name
  and state (`DeskTopTitle`), and at its right a running one's Topics (`TopicsButton`, its topics' sheet, with how many were updated since the last look), then "Needs you · n" (`NeedsOpen`: this Desk's count, orange; `To-do · n`, dim,
  while only items due later wait; none at all otherwise); either opens its drawer of Desks (below); then a
  status bar of one row at its right: its usage and model and, while it runs, its ⋮ (`DeskMenu`, its conversation alone: Compact, Reload rules
  while `rulesStale`, Clear, Stop; a stopped Desk has none; ■ is on the chat's typing bubble; those three are `DeskTools`;
  none of them, as on a stopped Desk never run, no row).
  Under the bar its warnings (`HeadlessWarnings`: the bridge's, and the web's own line for the schedules whose last run
  failed, with Open, their sheet); no bar with neither. The drawer of Desks (`desk/DeskDrawer.tsx`, below WIDE_QUERY only:
  App.tsx draws it while there is no sidebar) is Mantine's Drawer from the left, `min(88vw, 368px)` wide (style.css's
  `.desk-drawer`), the whole height, the screen dimmed: the PC's two columns, the rail (`Sidebar.tsx`'s `Rail`, its `pick`
  in place of its links) and the Desk on show's column (`DeskPanel` with `close`: ✕ beside its name, as wide as the
  drawer, an Ask closing the drawer first so the composer is in sight and keeps the focus, `closeDeskDrawer(false)`:
  Mantine's `returnFocus` off); `data-desk-drawer`, no `#sidebar` in it. It is a sheet on a history entry of its own
  (`sheet.ts`'s `historySheet('deskDrawer')`, at the same URL): Back, ✕, a tap on the dimmed screen and Escape
  (`useSheetEscape`: a row's menu open in it takes it first) close it, and leaving for another screen (an agent's Open,
  ⚙, `+`) closes it, Back onto its entry showing it again (an agent answered or closed lands on the drawer it was opened
  from). A Desk picked on its rail is `sheet.move`: `location.replace` to it, the entry marked again, the popstate that
  fragment navigation fires at once let by (`moving`), so the drawer stays open over the new Desk; a close after a
  move only takes the mark off (`replaceState`), the entry being the Desk's now, and Back goes to the Desk before.
- On a PC (`WIDE_QUERY`, as the sidebar: `theme.ts`'s `useWide`) there is
  no square, no drawer and no Needs you in the topbar (the sidebar has the rail and the column) and the topbar is the
  Desk's header, its state alone (`DeskState`: its name is the Desk's column's), then `DeskTools`; the bar keeps
  only its warnings (no bar without any). The Desk's column (`desk/DeskPanel.tsx`, the PC's sidebar's and the phone's
  drawer's: its needs, `NeedsList`, the blocked agents as `AgentRow`s, its question's line and its to-do list; then its
  other agents by urgency). Its to-do list is `web/src/todos/` (its CLAUDE.md).
- **Ctrl+1…9** (`desk/desk-keys.ts`, its own keydown listener, on `window` in capture, so the composer's keys never come
  first; App.tsx imports it): the N-th of the State's `orchestrators`, the rail's order, as its link does (`location.hash`).
  On a PC (`DESKTOP_QUERY`) it is always the app's (preventDefault: never the browser's tab switch), Ctrl alone, never an
  IME's key (`isComposing`, keyCode 229), which, as any on a touch device, is left alone. It does nothing while the rail is
  out of reach: a Mantine Modal open (`.mantine-Modal-content`: a Clear's confirm would else stay over another Desk;
  Settings, Rules, Schedules) or a row's sheet (`[data-modal-backdrop]`, a long press on a touchscreen PC), the token
  screen (`view.screen`, its State a stale one), and on a number with no Desk; an agent's drawer leaves the rail usable,
  so it goes on there. Chromium reserves none of Ctrl/Alt+1…9
  (`accelerator_table.cc`'s `kReservedCommandIds`): a page in a tab gets them first, so preventDefault stops the tab switch.
- `agentCards` (`desk/AgentRow.tsx`) feeds the
  rows and `deskSummary`. There is no list of every agent: each Desk lists its own.
  A Desk's agents are its column's rows, blocked first (under Needs you), then working, done, idle (`byUrgency`; `AgentRow`, with the time; a tap
  anywhere on one (but on its Ask or ↗) opens its menu, as a to-do item's (the shared `useRowMenu`/`ROW_TARGET`/`ROW_CLASS`/`ROW_ITEM`/`RowMenuItems`, in `shared/rows.tsx`; Enter/Space too;
  no button at rest, in every part of the column: with a mouse, while hovered, focused or its menu open, its actions in its time's and status's
  place, at its first line's right end where a to-do item's ✓ and ⋯ end (`RowActions`: one grid cell as wide as the wider of the two, so the
  name never moves or runs under them; `RowIcons` of `RowIcon`s, SVG, as tall as the line, a to-do item's too): Ask (a running Desk's), Open in herdr (↗, a PC's), ⋯ (the row's own
  click); on a touch screen a long press opens the same actions in `RowSheet`, and a swipe left uncovers Ask (a running Desk's) and More (that sheet;
  `useRowTouch`'s `swipe` without `done`: it doesn't go right)): on a PC Open in herdr first, then Show here, on a phone Open, on a running Desk's
  rows Ask the orchestrator (`askAbout`: `agentQuote`'s name, purpose, pane id and status into the Desk's composer, as a to-do item's Ask), and
  Stop agent…, the row's only Stop, which turns the row into its confirm (`StopConfirm`: what stopping cuts off, a working or waiting one's turn
  said so; Keep or Escape sends nothing, the Escape its own: `data-own-escape`, which the drawers' Escape leaves alone, sheet.ts's
  `ownEscape`; Stop sends `DELETE /api/panes/:id`, herdr's `pane.close`, its line then a spinner until the State drops
  the pane, a failure the row again and a toast; no modal: the drawer's ⋮ keeps `Modals.tsx`'s `stopAgentFlow`)). A blocked one is
  the way to its question, answered in its card in the Desk's chat (below), never on the row: Answer… is its one resting button.
  In place of its dim line what it waits on (`waitsOn`): its transcript's open AskUserQuestion (`questions.ts`'s `useQuestion`,
  as the card reads it: how many questions, their headers, the first one), else its screen's prompt (`blocked-prompts.ts`'s
  `usePrompt`, parsed as pane-view's panel does, `rowPrompt`, one with a question only; `isQuestion` tells a question's tab from
  a permission, "Asks for permission", its dashed rules line breaks), both read only while a row or a card shows a blocked pane,
  a pane the State no longer has blocked dropped, so its next wait starts afresh, a read drawn once the last finger lifts
  (`drawn`, `held`) as the list holds still; nothing read: the row as any other's. Answer… is its own click (not the row's
  menu, which has no answers): nav.ts's `answerAgent(paneId, close)` finds the pane's card in `#screen` (no overlay over it),
  calls `close(false)` (DeskPanel's: a phone's drawer of Desks, the focus left where it is) and on the next frame sends the
  card an `answer` event, which clicks its own Answer… (opened, its top at the chat's, unpinned, the first option focused with
  a mouse) or, open already, does the same there, and marks it (`data-highlight`, `HIGHLIGHT_MS` 2 s: an outline pulsing twice,
  style.css's `card-highlight`, unless motion is reduced); no card on show (an agent under Other, a stopped Desk's, nothing
  read): its drawer (`showAgent`). The card: `web/src/questions/` (its CLAUDE.md).
- A Desk's rows show only the panes in its state `agents` (its Claude
  account's, each agent pane's via `account.OfPane`, cached and re-checked every 60s by `account.PaneCache`). Any route to
  its `hl:<name>` (`#/pane/<id>`: notification clicks, stale links) is replaced by its Desk. herdr's
  `pane.agent_detected` (fires on detect *and* release) is rebuild-triggering, so agent presence and
  `launchCwd` stay current across exit/`cd`/relaunch in one shell. Its behavior lives in the bundled `orchestrator/rules.md`
  (and the user's local.md), not in code.

## Rows and lists under a finger (regression-prone)

- **Lists of agents have the terminal's hazard** (a node replaced under a finger cancels its gesture) (a Desk's column, in the PC's sidebar or a phone's drawer of Desks, and the rail). State pushes
  (agent_status_changed etc.) arrive constantly, so the scroll container must stay the **same element**, with
  the rows keyed by pane id (a recreated one snaps `scrollTop` to 0 and cancels an in-progress drag), and opt out of
  scroll anchoring (`[overflow-anchor:none]`: Chrome's scrolls it after a row a push moved). Like the terminal, it
  holds still while a finger is down and shows the latest State on the macrotask after touchend (`useHeldState`,
  `setTimeout(0)`, so a still tap's click lands first). e2e's P18 checks it on the drawer's column. A blocked row's reads
  (`questions.ts`'s and `blocked-prompts.ts`'s, what it waits on) are held the same way: the rows draw them once the last finger lifts (`drawn`, `held`),
  as a part of the row replaced under the finger would lose the touch's end and turn a tap into a long press.
- **A row a finger swipes or presses (`shared/RowTouch.tsx`'s `useRowTouch`: a to-do item's, an agent's, which goes left only)**: while the finger is down the row is moved by its
  style alone, never drawn anew (a node replaced under the finger loses its touchend, and the tap after it with it); what
  a gesture opens is laid over it (the long press's sheet) or comes at the lift (a swipe's Done), never at a threshold.
  Nothing waits for a click that may not come (no "swallow the next click" flag); a gesture's own touchend is cancelled
  instead. Its touchmoves, once a swipe's or a press's, are cancelled by a non-passive listener of its own (React's is
  passive): left to the browser, a fast swipe leaves a fling going and Chrome takes the next tap (one 300ms after the lift, not one 600ms after, over CDP) to stop it, so a
  Dismiss tapped right after the swipe that uncovered it did nothing (e2e's H9.swipe).

## An agent's row

- Each agent's row (and card) shows the agent's herdr name (`herdrName`, else its tab name), under it its purpose
  (state `purposes`, when given: two lines at most, all of it on hover), then one dim line,
  its location and git branch (each in full on hover, the location with its launch dir's whole path; a phone has neither), its kind (a Claude pane's model in its place once it has replied: state `models`, its transcript's last reply's, `transcript.LastModel`, found by the session herdr's snapshot and `agent.list` give, `AgentInfo.session`, so no herdr call, through a `account.PaneCache` of its own; a Codex pane's from the start, `account.PaneCodexModel`: its process's `-m`/`--model`, else its Codex home's `config.toml` `model`, none with a profile or `-c model=…`, as Codex 0.172's TUI runs its session in the shared app-server daemon, which runs herdr's session hook without the pane's env, so herdr ties the pane to no session and so to no rollout); the drawer title is the name, the model and the location, the purpose a small
  line under them. Rows of one status are most recent status change first, each naming its own location (`cardLocation`).
  The order is herdr's `stateChangeSeq` (a change
  not fetched yet counts as newest), then `sinceUnixMs`: that one lives only in bridge memory,
  so a bridge restart resets every row to "just now" — ordering by it alone sank agents
  working since before the restart. A cwd git can't resolve just renders plain (graceful degradation).

