# web/src/chat

The pane view: a worker's pane in its drawer, or a running Desk's chat. What the user sees is the docs'
(`guide/desk.md#chat`, `guide/app.md#pane-view-gestures`); each file's header says what it does. The pure transcript
readers are `web/src/transcript/`, a question's card and panel `web/src/questions/`, the topics `web/src/topics/`.

## Files

- `pane-view.ts` and `terminal.ts`: the imperative engines (`createPaneView`, `createTerminal`), one per opened pane.
  pane-view owns the chat log, the transcript probe, the pane's WS messages, the 3 s refresh, the screen's prompt
  (`opts.prompt`) and the chat's pin to its end; a Claude pane opens on its chat, on its terminal only once chosen for
  it (`chosenView`, for the app's life). terminal.ts: the buffer, fit and pinch, the wheel forwarding and fling.
- `read-line.ts`: how far a Desk's chat is read (`createReader`, pane-view's): what counts as read, the line's place, the
  bridge's mark (`activity.read`). ChatLog draws the line (`ReadLine`), Pane.tsx the ↑ N new (`UnreadAbove`).
- `Pane.tsx`: the React around `#pane-view` (a Desk's status bar `DeskBar.tsx`, the composer `Composer.tsx`, a pane's
  quick keys `InputBar`, the answer panel); `PaneHeader.tsx` (the drawer's header, its ⋮ `AgentMenu`: Open in herdr
  only at the PC width, `wide`, as on a phone it would switch the PC's herdr out of sight); `StoppedDesk.tsx`.
- `ChatLog.tsx` (the items, the outbox's bubbles, the typing bubble `Typing` with ■, the topic runs `TopicRun`,
  `Stopped` under a reply the model's safeguards stopped: a refused compaction has no mark but its words, so it names Clear
  as what is left from the start),
  `ChatItem.tsx` (one item: a notice, a schedule's `Instruction`, the interrupt marks, `Folding`, `Compaction`,
  `Fallback`), `Message.tsx` (a message's menu: Reply, Copy, Show raw text, Add to to-do; `showTodoSource`, a to-do
  item's Show in chat), `Markdown.tsx`, `chat-context.ts`, `Workers.tsx` (a notice's worker `Notice`, a post's head
  `ThreadHead`, a blocked worker's card `WorkerAsks`/`EndAsks`), `RepoPicker.tsx`, `SuggestionBar.tsx`, `pane-state.ts`
  (per pane), `post-keys.ts` (a PC's keys).

## What the chat reads from rules.md

A Desk's chat parses what `orchestrator/rules.md` has the orchestrator write, and the composer writes lines rules.md
has it read: change both sides together. `transcript/posts.test.ts` and `quotes.test.ts` read rules.md's own examples;
internal/activity's `TestReports` checks the bridge reads its tags.

- Written by the orchestrator (`transcript/posts.ts`): a post per topic, a line of `---` between them with a blank line
  on both sides (`splitPosts`; a `---` right under text is a heading's underline, and `***` and `___` are never a cut);
  a post's hidden first line, `<!-- topic <slug> [(<name>, …)][: <summary>] -->` or an older rules.md's `<!-- thread
  … -->`, and right under a topic's `<!-- parent <slug> -->` (`splitThread`); the suggestions' hidden block at a
  post's end, `<!-- suggest` (`splitSuggestions`; an older rules.md's one block at the reply's end is its last post's).
- Sent by the composer (`transcript/quotes.ts`), after a reply's quote: `> Repository: <path>` (`repoLine`/`parseRepo`)
  and `> Reading: <slug> — <summary>` (`topicLine`; `src/topics/CLAUDE.md`). Sent alone and at once (`Composer.tsx`'s
  `sendAtOnce`): `> Add to to-do: <excerpt>`, a quote of its own, and a suggestion's tap, its post's quote and topic line
  over it. Claude Code joins those sent as it wrote its reply into one user turn: `splitSent` cuts it again.
- A Desk's chat is dialogue only (`conversationItems`: tools and injected turns hidden, but questions and worker
  starts). The `[yoicks]` lines at a user turn's ends are notices (`splitNotices`); Claude Code's
  `[Request interrupted by user]` (`isInterrupt`) marks what a turn cut short (`notices.ts`'s pure `cuts`).

## The traps

- **One engine per opened pane.** The shell destroys it on leaving (`routing.tsx`'s `handleRoute` → `closePaneView`):
  `destroy()` stops its timers and listeners and every async continuation checks `destroyed`, so a stale response can't
  poison the next pane's view; within a pane, a read drops a response a newer read or push superseded. A drawer over a
  Desk suspends the Desk's view and leaves its DOM: the pane ids (`#pane-view`, `#chat-log`, `#terminal-output`,
  `#screen-pane`…) then exist twice, so select inside `.agent-drawer`.
- **The chat's pin** (pane-view's `pinned`) follows appends, images coming in and a shrinking box; a scroll up or a tool
  result opened past the end unpins it, and `Pane.tsx`'s ↓ shows meanwhile. Anything that grows the chat must tell it
  (a fold's toggle, a card's `load` event; a card being answered unpins it, `unpin`, until the user's own scroll).
- **Only the user's own scroll reads** what an automatic move brought in sight: a send (a suggestion's too), a question
  answered, and a reply or a topic picked or left that doesn't fit the screen hold what is unread by then (the reader's
  `hold`), until a finger moves up or down (across is a drawer's), a wheel, any scroll away from the end or going to the line (`release`). A new way for
  the code to move the chat must hold too, and never move the line in sight (e2e's H18).
- **Read on on another device**, the chat goes to the line's new place as if opened anew (`read-line.ts`'s `sync`), never
  under the user's eyes: only in a page hidden, just come back to, or untouched (no key, finger or wheel) for `LEFT_MS`;
  else it is `behind` until then, minutes untouched where the window has the focus, or the user's own scroll here. Traps: a
  screen left open in front reads what comes by itself, so a post read elsewhere as it came says nothing of where the user
  is; one the chat went to with nobody there would read on, and drag the other device along (`alone`: it reads nothing until
  touched); and just back, on a dead link, the old line's posts are read before the State comes (`on`, `anew`).
- **What moves under a thumb holds still**: the typing bubble keeps one width (18rem, the label cut short) so ■
  (`#btn-desk-interrupt`, the turn's only stop) never moves (e2e's H4.place); a suggestion tapped within `SETTLE_MS` of the
  chat going to its end, being filtered otherwise or a fold's toggle, sends nothing (pane-view's `moved`), and one sent
  leaves a chat scrolled up where it is.
- **The suggestions under the posts** (`transcript/topics.ts`'s pure `openReplies`) come from the transcript and the
  outbox alone, never from a state of this device: a reload and another device show the same.
- **The interrupt marks** must not draw the eye: the user's message says `interrupted` after its time as CSS content in
  the time's letters (`data-mark`; `data-cut` the hook), the reply `cut off`, both a shade lighter, no badge; a dim
  `interrupted` line only where the item over the cut carries neither mark.
- **A fold** (`Folding` over the pure `foldPost`, tagged posts past six non-blank lines) cuts where a block
  starts, not inside a code block or a list item, unless none starts in its first lines; its mask is in `lh`, never
  pixels. The user's own message (`own`) folds by its height as drawn instead, measured in the commit (the engine scrolls right after) and as its width changes, and is
  clipped, never cut in two: a cut would change the height measured. The
  tests' happy-dom has no height, the shot `chat-fold-own` has. `Message.tsx`'s `MenuOnTap`
  leaves a summary's tap to it; one opened stays open by its words for the app's life (`unfolded`). Copy, Reply and
  Show raw text take the whole message, and a code block's Copy the block as the whole message has it (`Markdown`'s `whole`),
  never as drawn: the fold may cut it. React opens its `<details>`, never the browser, and tells the pin at once: the
  browser's `toggle` comes before the words or a task late, and an item come meanwhile takes a chat still pinned to its end.
- **The composer is uncontrolled** (`Composer.tsx`): Mantine's Textarea without `autosize`, which would fight the value
  the code sets (`autoGrow` sizes it), and no `value` prop, so a State push never resets what is typed, an IME
  composition included. Enter sends only on a PC (`composer-keys.ts`), never the Enter that confirms an IME conversion
  (`isComposing`, or keyCode 229), and once per held key.
- **A typed `/clear`, `/reset` or `/new`** never reaches a Desk: Claude Code would clear the conversation at once, asking
  nothing, and the bridge follow the session it left. `Composer.tsx` (`CLEARS`) opens Clear's own dialog instead
  (`app/Modals.tsx`'s `confirmClear`, the one every Clear of a Desk asks through: keep what `ClearBody.tsx` says goes and stays true).
- **A send is sent once.** A text stays in the field until its send went: an Enter or Send meanwhile with the same
  words under the same draft key is that send and goes nowhere (`onTheWay`; not by its quote or topic, which change
  under it); one with images holds every send of its composer until it went. ■'s message given back (`takeBack`) goes
  after a draft, never in its place.
- **The terminal editing keys** (`composer-keys.ts`'s pure `terminalEdit`, then `terminalKey`) delete with the
  browser's own `execCommand('delete')`, so Ctrl+Z undoes them, then blur and refocus the field, which scrolls it to the
  caret (a selection set doesn't); e2e's P6.keys checks both in Chrome.

## The terminal (regression-prone)

- **Never replace the terminal's DOM during a touch**: the browser cancels the scroll gesture. A render waits in
  `pendingAnsi` while a finger is down or the user reads above the bottom, and is drawn on touchend or back at it.
- A pane with scrollback is one continuous buffer: `#term-history` (the scrollback, refreshed at most every 10 s) over
  `#term-live` (the screen, pushed). A pane with none (a full-screen app, Claude Code's `"tui": "fullscreen"`) has
  nothing to scroll locally: swipes go to the app as SGR wheel events (`POST /api/panes/:id/scroll`, batched, fling),
  for a pane whose history is empty and that has an agent (`appScrollPane`). Arrow keys are no substitute: Claude Code
  takes them for its composer's history.
- A double tap is two *stationary* taps (more than 10 px of movement within one disqualifies it), so a fast flick never
  triggers it.

## A PC's keys (`post-keys.ts`)

j and k go through the posts (`.chat-user`/`.chat-assistant`) of the chat on show; r, Enter, 1…9 and ? each click what
the mouse would, doing nothing of their own (the file's header lists them).

- One keydown listener on `window`, in bubble, so every capture listener's Escape has run first (Topics' leaves one
  typed in a field, the drawer's closes). Never in a text field (a radio or a checkbox is none: the drawer's
  Chat/Term), nor with a menu or a dialog open but the drawer (the focus in it, or lost to the page: a button disabled
  as it works). Escape in a Desk's composer blurs it for them, unless `Composer.tsx`
  took it (a message just sent, taken back); mid-IME it is the IME's.
- Escape in no field clicks the quote's × (`#composer-quote`), in a listener of its own, in capture and added before any
  other: one press does one thing, and by the bubble the dialog or the topic's view it closed is gone from the page (e2e's
  H20). Whatever else comes to close on Escape is a `[role=menu]`, a `[role=dialog]` or `data-own-escape`, or goes into
  its list. It never meets the take back, which needs the focus in the composer and no quote over it.
- The chat on show is the agent drawer's on `#/pane/…` (over the Desk's suspended under it; a closing one's lingers a
  moment), else `#screen`'s; none while its terminal shows. In a topic's view a `Gap`'s dimmed peek doesn't count
  (`[data-topic-peek]`); the user's messages it keeps in view, no answer having filed them, do.
- The post gets the focus through a `tabIndex` of -1 set as it does: never in the tab order, never on a phone, where a
  tap would focus it.
- 1…9: once a press (`!e.repeat`: a held one would walk the steps and send), not on `#/pane/…`, never `.ask-extra`
  (Type something, Chat about this, Dismiss) nor `[data-answer]` (a permission, a screen's or a Desk's own tool's: its digit would answer at once, unread); the
  question the focus is in (`[data-question-card]`, `[data-deferred]`), else the Desk's own open one
  (`#headless-prompt`, not minimized), else the first open card (`[data-card-head]`'s parent); the shown step only.
- i: the composer (`Composer.tsx`'s `focusEnd`) of the Desk or the drawer on show, not a disabled one (a question open).
  An agent's is there under its terminal only: under its chat (`Pane.tsx`'s `readOnly`) it is hidden, and the browser focuses
  no hidden field. `entered` swallows a held i's repeats, which would be typed there; e2e's H19 checks it in Chrome.
- `?` is `app/Modals.tsx`'s `showKeys`, the keys listed: keep it true when a key changes. Tests: the Desk's in
  `headless.test.tsx`, a card's in `questions/QuestionCard.test.tsx`, on the real panels.
