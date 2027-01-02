# web/src/desk

A Desk's frame around its chat: the topbar's parts, a phone's drawer of Desks, a PC's sidebar (the rail, the Desk's
column) and an agent's row. What the user sees is the docs' (`guide/desk.md#layout`, `#menu`; `guide/app.md#menu`, a
row and its menu); each file's header says what it does. The chat itself is `src/chat/`, a question's card
`src/questions/`, the to-do list `src/todos/`.

## Files

- `Sidebar.tsx`: a PC's sidebar (`#sidebar`, from `WIDE_QUERY` on, App.tsx's) on every screen but the token one: the
  rail (`Rail`, `#desk-rail`: a `DeskSquare` per Desk, `+`, the connection dot and the one `#btn-settings`) and the
  Desk on show's column with its resize handle.
- `DeskPanel.tsx`: the Desk on show's column (`#desk-panel`): its needs (`NeedsList`: its question, its blocked agents,
  its to-do list), its other agents by urgency, then Other, the agents no Desk's account lists (`deskGroups`); its parts are
  drawn as the right pane's (`shared/Column.tsx`: web/CLAUDE.md, the PC layout). In the drawer it is one scroll box with two
  tabs stuck to its bottom (below); on a PC `#desk-needs` and the `div` after the handle (`shared/Resize.tsx`'s
  `PANELS.needs`) are one each, sharing the height as the right pane's two (`--needs-share`, half each unmoved), by
  style.css's PC block. A new part goes in one of the two: its heading (`Head`) sticks to that one's top, To-do's to its
  bottom too, being right in `#desk-needs`.
- `DeskDrawer.tsx`: a phone's drawer of Desks (below `WIDE_QUERY`; the rail and the column in `shared/SideDrawer.tsx`'s
  left one), opened by a swipe right over the Desk, from the topbar's square (`DesksButton`) or Needs you (`NeedsOpen`: on
  Agents while one of the Desk's waits, else on To-do as the others).
- `DeskTabs.tsx`: a phone's row of Desks at the bottom (`#desk-tabs`, right after `#screen`, whose `--safe-bottom` it takes
  over: style.css), from two Desks on; hidden by the root's `data-keyboard` (App.tsx's `bindViewportHeight`), not by the
  focus: a tap on Send ends that first, and the row would come back under the finger.
- `AgentRow.tsx`: an agent's row (`AgentRow`, its menu, `StopConfirm`, `waitsOn`), the agents a Desk lists
  (`agentCards`), `useHeldState`, the topbar's ⚙ (`SettingsButton`). What it shares with a to-do item is
  `shared/rows.tsx` (`useRowMenu`, `ROW_TARGET`, `RowIcons`…) and `shared/RowTouch.tsx` (`useLongPress`, `RowSheet`);
  the order and groups `shared/dashboard-group.ts` (`byUrgency`).
- `desk-keys.ts`: Ctrl+1…9 on a PC. The stopped Desk's screen is `chat/StoppedDesk.tsx`; a running one's is the pane
  view of `hl:<name>` (`deskMode`), its status bar `chat/DeskBar.tsx` (`DeskTools`, `DeskMenu`, `HeadlessWarnings`).

## A Desk

- There is always one: with none configured, the bridge runs `default` (`TestNoDeskConfiguredIsTheDefaultOne`). A State
  with no Desk at all, which no bridge sends today, is `routes.ts`'s `none` (`NoDesks`); each State re-routes from it.
  Any route to `hl:<name>` (`#/pane/<id>`: a notification, a stale link) is replaced by its Desk.
- A Desk's account is its env's `CLAUDE_CONFIG_DIR`, else the default (`headlessRunner.account`); its rows are only the
  panes in its state `agents`, each pane's account by internal/account (`OfPane`, cached and re-checked each minute by
  `PaneCache`). herdr's `pane.agent_detected` fires on detect and on release, and rebuilds the State, so an agent's
  presence and `launchCwd` stay current across an exit, a `cd` or a relaunch in one shell.
- A Clear or a Reload replaces the Desk's child: `routing.tsx` holds the Desk through the gap (at most 8 s) until the
  new one is back under the same `hl:<name>`.
- What the orchestrator does lives in the bundled `orchestrator/rules.md` (and the user's `local.md`), not in code.
- The Desk on show is `shown.hash`'s (App.tsx), so a drawer or Settings in front of it leaves it marked and its column
  as it is; its rows have no Ask while an agent's drawer covers the composer.

## A phone's drawer of Desks

A sheet on a history entry of its own at the same URL (`DeskPanel.tsx`'s `deskSheet`): Back, ✕, a swipe left, the dimmed
screen and Escape (`useSheetEscape`: a row's menu or sheet open in it takes Escape first) close it; leaving for another screen
closes it, and Back onto its entry shows it again (an agent answered or closed lands on the drawer it came from).

- **To-do and Agents are tabs** (`shared/Column.tsx`'s `Tabs`, the right drawer's too), and only the one on show is drawn, so a
  closed drawer has no agent's row and reads no question of one. The blocked agents are under Agents, not Needs you as on a PC,
  their number on its tab in `NeedsBadge`: words, as Pages' `1 new`, don't fit beside the rail. What the Desk itself waits for
  (`data-asks`, `data-put-off`) is over both.
- **The tab is the sheet's `name`** (`sheet.turn`), so it is its history entry's: Back onto it is on the tab it was on, and
  every other opening says its own. `DeskPanel` holds it while the drawer slides out, until `SideDrawer` draws it anew.
- A Desk picked on its rail is `sheet.move`: `location.replace` to it, the entry marked again, the popstate that a
  fragment navigation fires at once let by (`moving`), so the drawer stays open over the new Desk; a close after a move
  only takes the mark off (`replaceState`), the entry being the Desk's now.
- An Ask closes it first, the focus not given back (`closeDeskDrawer(false)`), so the composer is in sight and
  keeps the focus. It carries `data-desk-drawer` and no `#sidebar`.

## Ctrl+1…9 (`desk-keys.ts`)

Its own keydown listener, on `window` in capture, so the composer's keys never come first. On a PC (`DESKTOP_QUERY`)
it is always the app's (preventDefault: never the browser's tab switch); never an IME's key (`isComposing`, keyCode
229), nor any on a touch device. It does nothing while the rail is out of reach: a Mantine Modal open
(`.mantine-Modal-content`: a Clear's confirm would else stay over another Desk), a row's sheet
(`[data-modal-backdrop]`), the token screen (`view.screen`: its State a stale one); an agent's drawer leaves the rail
usable. Chromium reserves none of Ctrl+1…9 (`accelerator_table.cc`'s `kReservedCommandIds`), so a page gets them first.

## An agent's row

- No button at rest. Below `WIDE_QUERY` a tap on it opens the agent, and it has no menu: its actions are its sheet's (`RowSheet`), which a long
  press opens, ⋯ with a mouse, or the button after the row (`agent-actions`, `sr-only` until the keyboard is on it; after the row, not in it: what is in
  a button ARIA has assistive tech read as its words alone). From that width on a click anywhere on it (but its Ask or ↗) opens its menu. With a mouse its actions show over its
  time and status while it is hovered, focused or its menu open (`RowActions`: one grid cell as wide as the wider of
  the two, so the name never moves or runs under them); on a touch screen of any width a long press opens the sheet.
- Stop agent… is the row's only Stop: the row turns into its confirm (`StopConfirm`), no modal (the drawer's ⋮ keeps
  `Modals.tsx`'s `stopAgentFlow`). Its Escape is its own (`data-own-escape`, which the drawers' Escape leaves alone:
  `sheet.ts`'s `ownEscape`); Stop is `DELETE /api/panes/:id`, then a spinner until the State drops the pane.
- A blocked row is the way to its question, answered in its card in the Desk's chat, never on the row: Answer… is its
  one resting button, its own click (`nav.ts`'s `answerAgent`: finds the card in `#screen`, closes the drawer, then
  sends the card an `answer` event the next frame; no card on show: the agent's drawer). In place of its dim line, what
  it waits on (`waitsOn`: `questions.ts`'s `useQuestion`, else `blocked-prompts.ts`'s `usePrompt`/`rowPrompt`), read
  only while a row or a card shows a blocked pane. The card: `src/questions/CLAUDE.md`.
- The order (`dashboard-group.ts`): blocked, working, done, idle; within a status, herdr's `stateChangeSeq` (a change
  not fetched yet counts as newest), then `sinceUnixMs`. Trap: `sinceUnixMs` lives only in the bridge's memory, so a
  restart resets every row to "just now"; ordering by it alone sank agents working since before the restart.
- Its kind is a Claude pane's model once it has replied (state `models`: `transcript.LastReply`, found by the session
  herdr gives, no herdr call) or a Codex pane's from the start (internal/account's `PaneCodexModel`, whose comment says
  why its session can't be found). A cwd git can't resolve renders plain.

## Rows and lists under a finger (regression-prone)

- **A list of agents has the terminal's hazard**: a node replaced under a finger cancels its gesture (a Desk's column,
  in the sidebar or the drawer, and the rail). State pushes come constantly, so the scroll container stays the **same
  element**, the rows keyed by pane id (a recreated one snaps `scrollTop` to 0 and cancels a drag), and it opts out of
  scroll anchoring (`[overflow-anchor:none]`: Chrome scrolls it after a row a push moved). It holds still while a finger
  is down and shows the latest State on the macrotask after touchend (`useHeldState`, `setTimeout(0)`, so a still tap's
  click lands first); e2e's P18 checks it on the drawer's column. A blocked row's reads are held the same way (`drawn`,
  `held`): a part of the row replaced under the finger would lose the touch's end and turn a tap into a long press.
- **A row does nothing under a finger that moves**, up, down or across (`useLongPress`: a to-do item's, an agent's): a tap
  and a long press are all it takes, and a swipe over it is never its own. It isn't drawn anew while the finger is down (a
  node replaced under it loses its touchend, and the tap after it); the sheet a press opens is laid over it. Nothing waits
  for a click that may not come (no "swallow the next click" flag): the press's own touchend is cancelled instead, and so
  are its touchmoves, by a non-passive listener of its own (React's is passive), or the list would scroll under the sheet.
