# web/src/todos

A Desk's to-do list in its column: `Todos.tsx` (also `needsYou`, the count on a Desk's square and a phone's Needs you)
over the pure `todos.ts`. What the user sees is the docs' (`guide/desk.md#todos`); the list's rules and its PR checks
internal/todo's note. A row's menu, icons and gestures are shared with an agent's row (`shared/rows.tsx`,
`shared/RowTouch.tsx`, `shared/swipe.ts`): their rules are `src/desk/CLAUDE.md`'s.

- **Mouse or touch goes by the pointer, never the width**: app.css's `mouse` variant (`(hover: hover) and (pointer:
  fine)`, as `composer-keys.ts`'s `DESKTOP_QUERY`; `theme.test.ts` checks they agree) and `touch`, the rest. A mouse gets
  ✓ and ⋯ over the first line's end (the row's `RowIcons`, `h-[1lh]`, so its height stays); a touch screen ○ at its
  left, a swipe right (Done, past `DONE_AT` of its width), a swipe left (Snooze, Dismiss, More) and a long press
  (`RowSheet`). A touch is decided once (`swipe.ts`'s `gesture`: a swipe when at least twice as far across as down,
  else the list's scroll). The menu and the sheet are built from one `RowAction[][]`.
- **The order** (`Order`, by the heading) is this device's (localStorage, as `terminalKeysOn`), of the items due now only;
  the State's and the `todo` tool's stays the oldest first.
- **Done, Dismiss and Snooze wait `UNDO_WINDOW`** (5 s) on a line with Undo before their request (`todoRequest`) goes,
  so an undone done never wakes the Desk. Meanwhile the item is out of every count (`openTodos`, which `needsYou`
  reads; `useActed`). The pending act is held in the module (`act`, `usePending`), not in the row, so a drawer closed
  or a Desk switched meanwhile still sends it. A sent one keeps its line until the State shows it (`settle`), not at
  its answer nor as its row goes, which would count the item again and let it be acted on twice; a failure puts it back
  with a toast. The focus, gone with what was pressed, goes onto Undo and back onto the item.
- **Snooze's choices** open right under it (`SnoozeChoices`, a `RowAction` `panel`: Menu.Items in the menu, so the arrows
  go through them), never a modal, which would fight the drawer's focus trap. Their times follow the minute's clock
  while it stays open, a pick is the time shown (`pick`: `Todos.tsx`'s comment), and before 05:00 tomorrow morning is
  that day's 09:00 (`todos.ts`'s `nextMorning`).
- An item's topic (`topics/Topics.tsx`'s `TopicMark`) and worker filter the chat (`nav.ts`'s `openTopic`, `openWorker`:
  their comments). Show in chat finds the post it came from (`transcript/conversation.ts`'s `todoSource`, read by
  `chat/Message.tsx`'s `showTodoSource`).
