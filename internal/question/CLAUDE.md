# internal/question

Answers a pane's dialog by its keys, over model alone: `keys.go`, pure, Claude Code's AskUserQuestion dialog read off a
screen (`parseAsk`) and the next key toward an answer (`askNext`); `answer.go`, the open question among a transcript's
items (`Open`), an answer checked against it (`CheckAnswers`) and typed in (`Drive`, over the caller's read and send and
a `Clock`); `prompt.go`, pure, a permission prompt's `ParsePrompt` and `PromptIdentity`, kept in step with
`web/src/questions/prompt.ts`; `ghost.go`, pure, `DropPromptGhost`.

The routes are internal/app's: `question.go` (`GET /api/panes/:id/question`, `openQuestion`: the pane's own transcript,
`resolvePaneTranscript`'s, only while the State has the pane blocked) and `question_answer.go` (`POST
/api/panes/:id/answer`). Their bodies, refusals and limits: `site/docs/en/reference/api.md`; the web's card:
`web/src/questions/CLAUDE.md`. What crosses files, or bites:

- **Never a key blind** (`Drive`): `askNext` gives one key for what the screen shows (an arrow, a digit, n, Enter, or
  text pasted by `pane.send_input`), it goes (`pane.send_text`), and the next is decided once the dialog's part of the
  screen has changed and held still (`settle`). ≤ 60 keys, 15 s.
- **Read whole or not at all**: the dialog is read to the hint under Chat about this (a preview or notes may hold the
  hint's words; 2.1.339's, which has none, is known by its place: `hint339`), and counts only read whole (`shows`: Chat
  about this, and with previews the Notes line; 2.1.339's hint). Done is the dialog gone.
- **409 `question_changed` with `step`**: a screen not showing the transcript's question, a tab its keys didn't move to
  (`expect`: the PC answered), a field holding other text, a review listing other answers, a dialog with another menu's
  rows under it (one drawn as text in a permission prompt's command, whose digit would press the prompt's: `parseAsk`'s
  `below`), or a key not shown within 2 s.
- `{chat}` goes to Chat about this, or from 2.1.339 presses Esc; a single-select pick is refused while its Type
  something holds text (2.1.339 would send the text as the pick's notes).
- **One answer per pane at a time** (`server.answering`, `/input`'s press too).
- **A message after the keys** (Chat about this's text, a prompt's) goes once the agent's turn has ended
  (`tellAfterTurn`), blocked under another `state_change_seq` than before the keys being a new question, which takes
  none; then its input box is cleared (`worker.ComposerClear`, as before a phone's message: 2.1.339's Esc leaves the
  dialog's typed texts there), and `worker.PromptTaken` gives it only to an agent of the account the pane had as the
  answer began (`worker.OwnPane`).
- Its log lines have ids and counts, never an answer.

## Tests

- `internal/question` runs on `testdata/ask-dialog` (2.1.332's dialog as captured, and 2.1.339's in `v341-*` and
  `v339-*`, their questions made up; the web's prompt tests read its permission screens too) and on a model of either
  dialog drawn from the keys typed so far (`fakeAsk`); the routes on fakeherdr's `Pane.Screen` (`World.Typed`).
- On the real Claude Code, no account: `tui_live_test.go` (`//go:build claudelive`, `TestClaudeTUI`; its header says
  what it does and how to run it). `scripts/claude-matrix.sh` runs it on any version, CI's `claude-matrix.yml` on the
  last 10, nightly. A failed run's last screen is in its output: what a `testdata/ask-dialog` update copies.

## Claude Code's dialogs (verified live; don't rediscover)

- **AskUserQuestion's dialog** (Claude Code 2.1.332 on haiku: a throwaway tmux session, then answers through a bridge
  on a private herdr; what keys.go reads, its header drawing it): the tool_use (every question, option, description,
  preview, multiSelect) is in the transcript before the dialog draws, though herdr may call the pane blocked a moment
  before the line is written; its tool_result once answered (`toolUseResult.answers` by question text, `annotations`
  {preview, notes}) or refused (Chat about this: is_error, "The user wants to clarify these questions…").
  Type something's placeholder is grey as the row's number, dim while focused, typed text plain: only an ANSI read
  tells text with its words from it (`placeholder*.ansi`).
  - Keys: a digit picks and moves on, but Type something's only moves the focus there, to type; on a multiSelect a
    digit ticks or unticks, the focus staying (an empty Type something too; one holding text wasn't tried). ↑/↓ move
    the focus (out of Type something too), ←/→ and Tab the tab, but in Type something ←/→ and digits are its text's;
    that row takes text typed or bracketed-pasted (on a multiSelect that ticks it; 900 characters are drawn whole,
    wrapped), then Enter.
  - With previews: no Type something; n opens the Notes (`Add notes on this design…`), and text, then Enter, picks the
    focused option with its notes; Chat about this is unnumbered (focused, the option keeps its ❯ too).
  - The Submit tab (`Review your answers`; a long question's lines as on its tab: `review-long.txt`): no notes; a
    single-select's text as typed; a multiSelect's picks in the options' order, then the text, `, `-joined, an item
    holding a comma quoted, its quotes escaped (`sameAnswer`); `⚠ Some questions are unanswered`; `1. Submit answers`,
    `2. Cancel`.
  - A permission prompt's tool_use is in the transcript before its dialog too; its **No** (a digit) ends the turn
    ("Interrupted · What should Claude do instead?"), herdr then calling it idle or done; Tab on it opens "No, and tell
    Claude what to do differently".
- **2.1.339's AskUserQuestion dialog** (2.1.339 and 2.1.341 in a private tmux, offline against a fake API; 2.1.337 still
  draws the one above; answered through `Drive` over tmux on all three, 110 and 50 columns; drawn in keys.go's header):
  its tool takes no `preview` (`description` required), so no preview form, and there is no Chat about this. Its keys
  are the ones above; its hint's words vary (`hint339`; a narrow pane drops parts and wraps the rest:
  `v341-narrow-field.txt`). A pick while Type something holds text sends that text as the pick's notes
  (`annotations.notes`, the review's `Note: …`). Esc refuses them all (is_error "The user doesn't want to proceed…",
  then `[Request interrupted by user for tool use]`: the turn ends) and leaves every tab's Type something text,
  answered or not, focused or not, in the agent's input box, one per line (2.1.337's Chat about this leaves it empty).
  A key sent as the dialog is drawn is lost (2.1.337 too; one 1.5 s later goes). The transcript's answers are as
  before. Shapes in `testdata/ask-dialog/v341-*` (2.1.341) and `v339-q1.txt`.
- **A permission dialog's screen moves above its box** (2.1.332 on haiku, a private herdr): the `●` of a running tool
  blinks (`● Calling …` of an MCP call, `● Fetch(…` of a subagent's), about every 0.7 s, while the dialog waits; a Bash
  or Edit waiting on its dialog doesn't. So a prompt's identity is its box's alone (`PromptIdentity` from the top rule
  `ParsePrompt` finds), or a read a second old 409s. The box holds the whole command, wrapped (each line after `│ `),
  so its top rule can be far above the options (14 lines for a five-line command). Shapes in
  `testdata/ask-dialog/permission*.txt`, made-up content.
- **A dialog counts down to its auto-block** (2.1.332: seen on a worker's permission, the rest read in its source):
  while an unattended session waits, a permission's box and an AskUserQuestion's review draw a `⚠ Claude Code will
  automatically block this request in 1:54…` line, redrawn each second (prompt.go's `countdown` has its forms); at 0
  the request is denied and the dialog goes. `countdown` (prompt.ts's `COUNTDOWN`) takes it out of a prompt's identity
  and of `askText`'s lines, or every answer 409s (`permission-countdown.txt`). The dialog gone, a prompt's answer is a
  409 `prompt_changed` at once, a question's a 409 `question_changed`.
