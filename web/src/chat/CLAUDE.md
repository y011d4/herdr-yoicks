# web/src/chat

The pane view, a worker's pane or a Desk's chat: `pane-view.ts` and `terminal.ts`, the imperative engines, and the
React parts around them (`Pane.tsx`, `ChatLog.tsx`, `ChatItem.tsx`, `Composer.tsx`, `DeskBar.tsx`, `PaneHeader.tsx`,
`Workers.tsx`). The pure transcript readers are `web/src/transcript/`.

- The `[yoicks] …` lines at either end of a user turn render as dim lines (`splitNotices`; a schedule's instruction, its `[yoicks] | ` lines folded in, as one, `ChatItem.tsx`'s `Instruction`: on one line cut to the chat's width, `oneLine`, until a tap shows it as written), the rest as its bubble; Claude Code's own user turn where a turn was interrupted (`[Request interrupted by user]`, `isInterrupt`) marks what it cut short (`transcript/notices.ts`'s pure `cuts`, drawn by `ChatItem`'s `cut`, in a pane's chat too): the user's last message before it (the one ■ gives back) says `interrupted` after its time, as CSS content in the time's own small dim letters (`08:53 · interrupted`: its `data-mark`, `data-cut` the hook; the word alone where no time shows), the last thing said in reply `cut off`, their bubbles a shade lighter and no badge (it must not draw the eye: the chat reads on past it), and the turn itself is a dim `interrupted` line only where the item right over it carries neither mark (found going back past tools and the lines `conversationItems` makes from a tool's result; a `[yoicks]` wake-up's turn has no message to mark); an `agent_start`, `agent_prompt` (`sent to <name>: <the task's first line, cut short>`, or `not sent to <name>: <why>`) or `worktree_remove` result shows as such a line (`conversationItems`), and a worker's name in one is a button that opens its drawer (`chat/Workers.tsx`'s `Notice`; the State's `agent.herdrName`, from `agent.list`, `nav.ts`'s `openAgentNamed`). Its composer
  takes images (+ or paste; `image.ts` scales them to JPEG, the bridge's `imageBlocks` checks them), and beside + the repository its next message is about (`RepoPicker`: Any, its `repos` read from `GET /api/config` as it opens, where its agents are, `agentRepos`; each path a `PathText`, from ~ under the view's `desk`, cut in the middle before its last part, never wider than the menu; its Edit… is `openSettings(desk, 'repos')`: Settings reads it as it opens (`settingsFieldAsked`) and its first form focuses that field, once (a pick of a Desk or of General drops it); kept as `drafts.ts`'s `setRepo`, sent after the quote as `> Repository: <path>`, `transcript/quotes.ts`'s `repoLine`/`parseRepo`, which rules.md reads; dropped once sent), and over it what its latest reply suggests sending next (`SuggestionBar`: rules.md has the orchestrator end a reply with a hidden `<!-- suggest` block, `transcript/posts.ts`'s `splitSuggestions`, which `conversationItems` takes off the chat; pane-view's `opts.suggest` folds `latestSuggestions` into `chat/pane-state.ts`'s per-pane `setSuggestions`; a tap sends one as written, its pencil `addToDraft`s it; anything sent clears them; buttons only, never under Needs you; none while a question is open or it works, which would drop ■ by the bar's height as the transcript caught up); a tap on one, attached or sent, opens it full screen (`previewImage`: its own history entry, so Back closes it). A selection's Copy is the browser's own, the text as shown; a message's menu (`Message.tsx`'s `Repliable`: a tap, a right click or its ⋮, in a worker's chat too, which has Copy and it only) has Show raw text, its prose as written (chat-context's `Raw`, read by `Markdown.tsx`), to select and copy as Markdown, until Show formatted.
- A Desk's chat is dialogue-only
  (`conversationItems` hides tools/injected turns, but for questions and worker starts, and shows a message as its posts, `splitPosts`: rules.md has it
  write one per topic, a line of `---` between them with a blank line on both sides, each then a message with its own Reply, Copy and time (and Add to to-do: its line `> Add to to-do: <excerpt>` sent at once, `Composer.tsx`'s `addToTodo`, from which rules.md has the orchestrator add the items; the next item that Desk adds within 2 minutes then plays no sound, `shared/sound.ts`'s `askedToAdd`); a `---`
  right under text (a heading's underline), `***` and `___` are never a cut; a post's hidden first line, `<!-- topic <slug>
  [(<name>, …)][: <summary>] -->` (rules.md's, on each post about a piece of work, its summary for what the user must know;
  internal/activity's TestReports checks the bridge reads its examples) or an older rules.md's `<!-- thread <name>[, <name>…][: <summary>] -->`,
  `splitThread`, names its topic and the workers it is about: never shown, its topic chips where it is in several (each its color first, `TopicMark`; in one, its run of the chat names it: `ChatLog.tsx`'s `TopicRun`, along a bar of its color), its workers and its summary on top
  of its bubble, `Workers.tsx`'s `ThreadHead` (the summary the post's headline: a line of its own, bold, the text's color, wrapped), each name with its status now (one whose names don't read names nobody, its
  words the summary: a tag alone never vanishes; a summary wraps, never cut: the chat reads by them). A tagged post past
  six non-blank lines folds after its first three (`ChatItem.tsx`'s `Folding`, `transcript/posts.ts`'s pure `foldPost`: the
  cut taken back to a line that starts a block, so never inside a code block or a list item where one starts earlier; rules.md
  has the orchestrator put what the user must do in those lines), under them the start of the rest (an inert copy, out of
  the focus and of a reader's reach), the two cut to four lines of the text high, the fourth fading out under a mask (in
  `lh`, never pixels, `FOLD_SHOW + 1.5`: half a line for the space between blocks; past six, so a fold hides three lines
  past the one fading at the least), the rest behind a native `<details>`' summary drawn as Mantine's
  outline Button (`component="summary"`: a disclosure button to a reader), `Show more · N lines` / `Show less` (`data-fold`; pane-view's pin hears its toggle; `Message.tsx`'s `MenuOnTap` leaves a summary's tap
  to it), one opened kept open by its words for the app's life (`unfolded`); Copy, Reply and Show raw text take the whole
  post, and an untagged post, a user's turn, a card or a pane's chat never folds.
- While its State says `working`, a typing
  bubble at the chat's end, after the outbox (`ChatLog.tsx`'s `Typing`, from pane-view's `showTyping`: three dots,
  `motion-safe`, what it does, `compacting…`, else `latestActivity`, its latest tool by its own name, else `thinking…`, and
  at its end ■, `#btn-desk-interrupt`, the turn's only stop (the bubble 18rem wide whatever it says, the label cut short, so ■ never moves sideways: e2e's H4.place), through `createChatLog`'s `interrupt`: on what it stops, away
  from Send, which a message written mid-turn still takes; Pane.tsx's live region says only that it works), where a
  compaction cut the conversation a divider across the chat (`ChatItem.tsx`'s `Compaction`, from transcript/notices.ts's `COMPACTION`:
  `Compacted · context 64% → 12%`, the figures by its item's id from state `headless.compactions`, set once Claude Code has said
  them; `Compacted automatically` for Claude Code's own, its line says so, or the bridge's early one, its figures' `auto`; `Compaction failed: …` in orange), nothing over the composer, and a
  composer (a Desk has no terminal: ■ on the typing bubble interrupts, and what the bridge gives back, the message just sent, goes into the composer again: `Composer.tsx`'s `takeBack`, after a draft there, never in its place (a send still on its way is no draft: once sent it is cut from the composer, `afterSend`); its quote the composer's when that has none, its images attached again; focused, to edit and send).

## Touch/DOM rules (regression-prone)

- **`terminal.ts`: never replace terminal DOM during an active touch** — the browser cancels
  the in-progress scroll gesture. Renders defer via `pendingAnsi` while
  `terminalTouchActive` or scrolled above the bottom, and flush on touchend /
  return-to-bottom.
- **`pane-view.ts` / `terminal.ts`: one instance per opened pane.** Each opened pane gets its own
  `createPaneView` / `createTerminal`, and the shell destroys it on leaving (`app/routing.tsx`'s
  `handleRoute` → `closePaneView`): `destroy()` stops its timers and listeners, and
  every async continuation checks `destroyed`, so a stale response can't poison the next pane's
  view. Within a pane, reads also drop a response a newer read or WS push superseded. A drawer
  opened over a Desk suspends the Desk's view (no timers, messages or reads; resumed on close) and leaves its DOM: the pane ids (`#pane-view`,
  `#chat-log`, `#terminal-output`, `#screen-pane`…) then exist twice, so select inside `.agent-drawer`.
- **`chat/Composer.tsx`: the composer is uncontrolled.** The textarea (Mantine's Textarea, without `autosize`, which
  would fight the value the code sets: `autoGrow` sizes it) has no `value` prop, so a state
  push never resets what is being typed, an IME composition included. Enter sends only on a PC
  (Shift+Enter: a newline), never the Enter that confirms an IME conversion (`isComposing`, or
  keyCode 229), and once per held key (`composer-keys.ts`); on a touch device only Send sends. On a PC whose Settings
  turned them on (`terminalKeysOn`, localStorage, off by default) a terminal's editing keys (Ctrl+W/U/K/H delete, Ctrl+A/E
  move, by the line between breaks; Ctrl+W's word by `Intl.Segmenter`, as Ctrl+Backspace takes one, so Japanese goes by
  its words, a punctuation mark with the word before it; none mid-IME): the pure `terminalEdit` says the range, `terminalKey` deletes it with the browser's own
  `execCommand('delete')`, so Ctrl+Z undoes it, then blurs and refocuses the field, which scrolls it to the caret (setting a selection doesn't; e2e's P6.keys checks both in Chrome). A text stays in the field
  until its send went: an Enter or Send meanwhile with the same words under the same draft key is that send, and goes
  nowhere (`onTheWay`; not by its quote or topic, which an earlier send's success or the transcript changes under it); one
  with images holds every send of its composer until it went.
- **`post-keys.ts`: j and k on a PC** (`DESKTOP_QUERY`; Pane.tsx imports it, one keydown listener of its own on window,
  in bubble, so every capture listener's Escape has run: Topics' leaves one typed in a field, the drawer's closes): the
  posts are the `.chat-user`/`.chat-assistant` of the chat on show (on `#/pane/…` the agent's drawer's, over the Desk's
  suspended under it, else `#screen`'s: a closing drawer's lingers a moment; none while its terminal is on show), but a
  `Gap`'s dimmed peek (a topic's view keeps the user's messages no answer has filed in view: they count); j the next, k
  the one before, the first the latest (a topic's view: its latest), and so again once the focus left the posts (a Desk or a
  topic switched). The post gets the focus (a `tabIndex` of -1
  set as it does: never in the tab order, never on a phone, where a tap would focus it), so its outline is style.css's
  `:focus-visible` and the next j goes on from it, or from its ⋮; `scrollIntoView`, `start` for one taller than the
  chat, else `nearest` (its `scroll-margin` keeps the outline in view). Never in a text field (the event's target; a
  radio or a checkbox is none: the drawer's Chat/Term), nor with a menu or a dialog but the drawer's open (the focus in
  it or lost to the page: a button disabled as it works). Escape in a Desk's composer, which no other handler takes,
  blurs it for them; mid-IME it is the IME's. happy-dom gets a complex `:not()` wrong: the filters are `closest`
  calls, as the tests check.
- **`post-keys.ts`'s other keys**, past the same guards, each a click on what the mouse would click, so it does what
  that does and nothing of its own: **r**, the post with the focus (j's, or its ⋮) → its `.chat-reply` (↩: the quote,
  the composer focused; its default prevented, so the r isn't typed there; none in a pane's chat); **Enter** on the post
  itself (on its ⋮, the button's own) → its fold's `summary` (`Folding`'s Show more/less; none: not taken); **1…9**,
  once a press (`!e.repeat`: a held one would walk the steps and send), not on `#/pane/…` → the N-th `.ask-opt` but
  `.ask-extra` (Type something, Chat about this, Dismiss) and `[data-answer]` (a card read off a screen: a permission's
  digit answers at once) of the question the focus is in (`[data-question-card]`, `[data-deferred]`: one put off),
  else of the Desk's own open one (`#headless-prompt`, not minimized), else of the first open card (its
  `[data-card-head]`'s parent): a single choice's goes on, a multiSelect's ticks (`QuestionParts.tsx`'s `Option`); the
  shown step only (a step is the first unanswered one unless the user went back to another). **?** → app/Modals.tsx's
  `showKeys`, the keys listed (a Markdown list in `Markdown`): keep it true when a key changes. Tests: the Desk's in
  `headless.test.tsx`, a card's in `questions/QuestionCard.test.tsx`, on the real panels.
- `terminal.ts`: double-tap detection requires two *stationary* taps (movement > 10px within
  a touch disqualifies it) — fast swipe flicks must not trigger it.
- WS pushes are deduped server-side against the last serialized state;
  `sinceUnixMs` carries over across re-snapshots so rebuilds don't defeat it.
