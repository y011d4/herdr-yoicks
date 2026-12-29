# web/src/questions

A question waiting on the user: a blocked worker's card in the Desk's chat (`QuestionCard.tsx`), the Desk's own panel
over its composer and a pane's screen prompt (`PromptPanel.tsx`), and what both share (`QuestionParts.tsx`). What the
user sees is the docs' (`guide/desk.md#questions`, `#worker-asks`); the answers' contract `reference/api.md`
(`/answer`). Each file's header has its rules.

- **Reads**: `questions.ts`'s `useQuestion` (the transcript's open AskUserQuestion, `GET /api/panes/:id/question`) and
  `blocked-prompts.ts`'s `usePrompt` (the screen's prompt, where the transcript has none), only for a blocked pane a
  card or a row (`desk/AgentRow.tsx`) shows (once for one in a closed drawer, `behind`); a read landing while a finger is down is drawn once it lifts (`drawn`,
  `held`: `src/desk/CLAUDE.md`'s rows).
- **Where a card is** (`chat/Workers.tsx`'s `WorkerAsks`, `EndAsks`): under the worker's last `→ blocked` notice while
  the chat has it (`notices.ts`'s `lastBlocked`), else at the chat's end, where it then stays until the wait is over
  (`atChatEnd`), so a notice coming in later doesn't move a card being typed in. A blocked agent of the Desk's account
  always has a card in a running Desk's chat, once something of its wait is read.
- **A card's state** (`useCard`: open, the step, what each question was given) lives in module Maps by pane and
  question, so a close, a State push or the chat drawn anew keeps it, until the pane isn't blocked.
- **Answer…** opens the card in place and unpins the chat (pane-view's `unpin` event: `held`, until the user's own
  scroll or the ↓); its row's Answer… sends the card an `answer` event (`nav.ts`'s `answerAgent`). Its growing is a
  `load` event, which the chat's pin follows.
- **Sticky head and foot**: the card has no scroll box between it and `#chat-log` (no Mantine Card: its overflow), as
  `sticky` needs; `top-[-12px]` and `bottom-[-20px]` sit inside the chat's padding; a field's scroll margins are their
  heights (`--card-head`, `--card-foot`, from a ResizeObserver); a field focused on a touch screen shrinks the head
  (`touch:group-has-[textarea:focus]/card:`).
- **A screen's prompt** is answered by one digit, a keystroke that picks and submits, with the prompt's identity: the
  bridge presses only into that prompt, else 409. `prompt.ts`'s parsing and identity are mirrored in Go
  (internal/question's `prompt.go`), kept in step by `testdata/vectors/prompt.json`, which both sides' tests run.
- A 409 (`question_changed`, `prompt_changed`) toasts, reads the question again and opens it at the step it stopped at.
- **Hooks** `chat/post-keys.ts`'s 1…9 rely on (`src/chat/CLAUDE.md`): `ask-opt`, `ask-extra`, `data-answer`,
  `data-deferred`, `data-question-card`, `data-card-head`, `#headless-prompt`; and e2e's `data-card-foot`. Keep them.
