# internal/question

Answers a pane's dialog by its keys, over model alone: `keys.go`, pure, Claude Code's AskUserQuestion dialog read off a
screen (`parseAsk`) and the next key toward an answer (`askNext`); `answer.go`, the open question among a transcript's
items (`Open`), an answer checked against it (`CheckAnswers`) and typed in (`Drive`, over the caller's read and send and
a `Clock`); `prompt.go`, pure, a permission prompt's `ParsePrompt` and `PromptIdentity`, kept in step with
`web/src/questions/prompt.ts`; `ghost.go`, pure, `DropPromptGhost`. The routes that use it are internal/app's:

- `question.go` / `question_answer.go` — a blocked worker's question, and its answer by keys (`internal/question`).
  `GET /api/panes/:id/question`: the last AskUserQuestion of the pane's own transcript (`resolvePaneTranscript`'s)
  while no tool_result answers it (`openQuestion`, `question.Open`), only while the State has the pane blocked; `{id:
  ""}` otherwise (the web reads the screen then: a permission, Codex, no transcript here). `POST
  /api/panes/:id/answer` (`{id, answers}`, `{id, chat}`, or a screen prompt's `{prompt, press, text?}`) types it into
  the dialog: `question.Drive` reads the screen, `askNext` (pure, over `parseAsk`) gives one key for what it shows (an
  arrow, a digit, n, Enter, or text pasted by `pane.send_input`), it goes (`pane.send_text`), and the next is decided
  once the dialog's part of the screen has changed and held still (`settle`). The dialog is read to the hint under
  Chat about this (a preview or notes may hold the hint's words; 2.1.339's, which has none, is known by its place:
  `hint339`) and counts only read whole (`shows`: Chat about this, and with previews the Notes line; 2.1.339's hint);
  done is the dialog gone. `{chat}` goes to Chat about this, or from 2.1.339 presses Esc; a single-select pick is
  refused while its Type something holds text (2.1.339 would send the text as the pick's notes). A screen not showing
  the transcript's question, a tab its keys didn't move to (`expect`: the PC answered), a field holding other text, a
  review listing other answers, a dialog with another menu's rows under it (one drawn as text in a permission prompt's
  command, whose digit would press the prompt's: `parseAsk`'s `below`), or a key not shown within 2 s stops it: 409 `question_changed` with `step`; ≤ 60
  keys, 15 s. One answer per pane at a time (`server.answering`, `/input`'s press too: 409 `answer_in_progress`;
  `/input`'s other input and `/scroll` are refused while one types). Chat about this's text, and a prompt's, go once the agent's turn has ended
  (`tellAfterTurn`: `agent.get` each 250 ms on the server's clock until idle/done, blocked under another
  `state_change_seq` than before the keys being a new question, which takes none; then its input box cleared
  (`worker.ComposerClear`, as before a phone's message: 2.1.339's Esc leaves the dialog's typed texts there) and
  `worker.PromptTaken`, deliverTask's prompt and take-up, only to an agent of the account the pane had as the answer
  began, `worker.OwnPane`). Its log
  lines have ids and counts, never an answer. `internal/question` is tested on `testdata/ask-dialog` (2.1.332's dialog
  as captured, and 2.1.339's in `v341-*` and `v339-*`, their questions made up; the web's prompt tests read its
  permission screens too) and on a model of either dialog drawn from the keys typed so far (`fakeAsk`); the routes on
  fakeherdr's `Pane.Screen` (`World.Typed`). On the real Claude Code: `tui_live_test.go` (`//go:build claudelive`,
  `TestClaudeTUI`), its TUI in a private tmux on tools/fakeapi (no account), the fake model's AskUserQuestion (a
  multiSelect, then a single-select) found by `Open` in the transcript, answered by `Drive` over tmux (`capture-pane
  -e`, `send-keys`, a bracketed paste), and the answers checked in the transcript's tool_result and the model's next
  request; `scripts/claude-matrix.sh` runs it on any version, CI's `claude-matrix.yml` on the last 10, nightly. A
  failed run's last screen is in its output: what a `testdata/ask-dialog` update copies.

## Claude Code's dialogs (verified live; don't rediscover)

- **AskUserQuestion's dialog** (Claude Code 2.1.332 on haiku: a throwaway tmux session, then answers
  through a bridge on a private herdr; what keys.go reads): the tool_use (every question, option,
  description, preview, multiSelect) is in the transcript before the dialog draws, though herdr may call the pane
  blocked a moment before the line is written; its tool_result once answered (`toolUseResult.answers` by question
  text, `annotations` {preview, notes}) or refused (Chat about this: is_error, "The user wants to clarify these
  questions…"). Drawn: a rule, `←  ☐ Base  ☒ Sections  ✔ Submit  →` (☒ answered; one single-select question has
  ` ☐ Base`, no tabs and no review: its answer submits it), the question (a long one's lines each start `│ `), the
  numbered options with their descriptions under them (at the label's column), `N. Type something.` (typed text in its
  place; the placeholder grey as the row's number, dim while focused, typed text plain: only an ANSI read tells text
  with its words from it, `placeholder*.ansi`), multiSelect's
  `[ ]`/`[✔]` boxes and its `Next` row (`Submit` on the last question), a rule, `N. Chat about this`, the hint. A
  digit picks and moves on, but Type something's only moves the focus there, to type; on a multiSelect a digit ticks
  or unticks, the focus staying (an empty Type something too; one holding text wasn't tried). ↑/↓ move the focus
  (out of Type something too), ←/→ and Tab the tab, but in Type something ←/→ and digits are its text's; that row
  takes text typed or bracketed-pasted (on a multiSelect that ticks it; 900 characters are drawn whole, wrapped),
  then Enter. With previews: no Type something, the preview's box right of the options, `Notes: press n to add
  notes` under it (n: `Add notes on this design…`; text, then Enter picks the focused option with its notes), Chat
  about this unnumbered (focused, the option keeps its ❯ too). The Submit tab: `Review your answers`, ` ● <question>`
  and `→ <answer>` each (a long question, as a worker's often are, after a `│` on each of its lines, ` │ ● <question>`
  then ` │   …`, as on its tab: `review-long.txt`; no notes; a single-select's text as typed; a multiSelect's picks in the options' order, then
  the text, `, `-joined, an item holding a comma quoted, its quotes escaped: `bug, "see \"docs\", later"`; `⚠ Some
  questions are unanswered`), `1. Submit answers`, `2. Cancel`. A permission prompt's tool_use is in the transcript
  before its dialog too; its **No** (a digit) ends the turn ("Interrupted · What should Claude do instead?"), herdr
  then calling it idle or done; Tab on it opens "No, and tell Claude what to do differently".
- **2.1.339's AskUserQuestion dialog** (2.1.339 and 2.1.341 in a private tmux, offline against a fake API; 2.1.337
  still draws the one above; answered through `Drive` over tmux on all three, 110 and 50 columns): its tool takes no
  `preview` (`description` required), so no preview form, and there is no Chat about this. Drawn: a rule, `  Ask  Base
  ✔   Sections   Submit` (✔ answered; a narrow pane wraps it, to `Submit`; one question `  Ask · Base`, whose answer
  submits it, a multiSelect one's Submit too: no review), the question (`│ ` lines when long), the options at two more
  columns (`  ❯ 1. main`), `N. Type something else` (grey, dim while focused, typed text plain, as above), the boxes,
  `Next` (`Submit` for one question), a blank line, the hint, whose words vary (`↑/↓ to navigate · ←/→ to switch ·
  enter to select · esc to cancel`, 2.1.339 capitalising Enter and Esc; `space to toggle` on a multiSelect; in Type
  something `enter to submit · ctrl+g to edit in Vim · esc to cancel`; a narrow pane drops parts and wraps the rest:
  `v341-narrow-field.txt`). Its keys are the ones above. A pick while Type something holds text sends that text as
  the pick's notes (`annotations.notes`, the review's `Note: …`). The Submit tab: `  Base:      docs/x` for each
  question, by header (a long answer wrapped under its column; a grey `Not answered`), `1. Submit answers`, `2.
  Cancel`. Esc refuses them all (is_error "The user doesn't want to proceed…", then `[Request interrupted by user
  for tool use]`: the turn ends) and leaves every tab's Type something text, answered or not, focused or not, in the
  agent's input box, one per line (2.1.337's Chat about this leaves it empty).
  A key sent as the dialog is drawn is lost (2.1.337 too; one 1.5 s later goes). The transcript's answers are as
  before. Shapes in `testdata/ask-dialog/v341-*` (2.1.341) and `v339-q1.txt`.
- **A permission dialog's screen moves above its box** (Claude Code 2.1.332 on haiku, a private herdr):
  the `●` of a running tool blinks (`● Calling …` of an MCP call, `● Fetch(…` of a subagent's), about every 0.7 s,
  while the dialog waits; a Bash or Edit waiting on its dialog doesn't. So a prompt's identity is its box's alone
  (`question.PromptIdentity` from the top rule `ParsePrompt` finds), or a read a second old 409s. The box holds the
  whole command, wrapped (each line after `│ `), so its top rule can be far above the options (14 lines for a
  five-line command).
  Shapes in `testdata/ask-dialog/permission*.txt`, made-up content.
- **A dialog counts down to its auto-block** (2.1.332: seen on a worker's permission, the rest read in its source):
  while an unattended session waits, a permission's box (after its reason, above `Do you want…`) and an
  AskUserQuestion's review (above `Submit answers`) draw `⚠ Claude Code will automatically block this request in 1:54,
  to avoid holding up an unattended session`, redrawn each second (`in about 2 minutes` with reduced motion), wrapped
  at another space on a narrow pane as the time gets shorter; at 0 the request is denied and the dialog goes.
  `countdown` (prompt.go; prompt.ts's `COUNTDOWN`) takes it out of a prompt's identity and of `askText`'s lines, or
  every answer 409s (`permission-countdown.txt`). The dialog gone, a prompt's answer is a 409 `prompt_changed` at
  once, a question's a 409 `question_changed`.
