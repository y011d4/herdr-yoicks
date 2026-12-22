# web/src/questions

- In the Desk's chat a blocked worker has its card (`QuestionCard.tsx`): under its last status notice where that says `→ blocked`,
  while the State has it blocked still (`transcript/notices.ts`'s `lastBlocked`, `Workers.tsx`'s `WorkerAsks`: its pane by
  `agent.herdrName`, nav.ts's `paneNamed`), else, for a blocked agent of the Desk's account that no notice carries, after the
  chat's items (`EndAsks`, before the outbox and the typing bubble). Drawn at the end, it stays there until the wait is over
  (`questions.ts`'s `atChatEnd`), so a notice coming in later doesn't move a card being typed in; under its notice it is only
  while the chat has that notice, so a Clear, a fresh session or a reload without it puts the card at the end: a blocked
  agent of the Desk's account always has its card in a running Desk's chat, once something of its wait is read. What it shows is the pane's
  open AskUserQuestion (`questions.ts`'s `useQuestion`: `GET /api/panes/:id/question` as it turns blocked and every 10 s while a
  card shows it, a first none read again 1.5 s on before it counts), else its screen's prompt (`blocked-prompts.ts`'s
  `usePrompt`), else nothing. A question's card is closed at first (who, how many and their headers, the first one, Answer…,
  Screen); Answer… opens it in place, the chat brought to its top and held (pane-view's `unpin` event: `held`, so reaching the
  end doesn't pin it again until the user's own scroll or the ↓). Open: `QuestionParts.tsx`'s parts, as the Desk's own panel
  (`HeadlessPrompt`): `steps` (and Review among several), every `Option`, a single choice's tap going on (the only question's
  sending), a multiSelect's ticks and Next, Type something an `OwnField` of one `line` (Enter goes on, a phone's too, a newline
  a space), a preview's text in a `<pre>` and its notes field (no Type something there, as the TUI), Review with Edit, Send
  answers: `POST …/answer {id, answers: [{pick, text?, notes?}]}`; Chat about this `{id, chat}`. Its head (`data-card-head`) and
  foot (`data-card-foot`) are `sticky` at the chat's edges (`top-[-12px]`, `bottom-[-20px]`: sticky sits inside the chat's
  padding), no scroll box between them and `#chat-log` (no Mantine Card: its overflow), a field's scroll margins their heights
  (`--card-head`, `--card-foot`, a ResizeObserver), and a field focused on a touch screen shrinks the head
  (`touch:group-has-[textarea:focus]/card:`). A screen's prompt is always open (a permission's No opens a field: `{prompt,
  press, text}`). What a card was given (`questions.ts`'s `useCard`, by pane and question) outlives a close, a redraw and the
  chat drawn anew, until the pane isn't blocked. Sending, "Sending…"; sent, "✓ You answered …" until the State moves it; a 409
  `question_changed`/`prompt_changed` toasts, reads it again and opens it at the step it stopped at. Its growing is a `load`
  event (a ResizeObserver), which the chat's pin to its end follows. On a PC, 1…9 pick an open card's options, or the Desk's own
  question's (`chat/post-keys.ts`, its CLAUDE.md): keep the `ask-opt`, `ask-extra`, `data-answer`, `data-deferred` and `data-card-head` hooks.
