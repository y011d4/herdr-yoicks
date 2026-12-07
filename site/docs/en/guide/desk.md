# The Desk

A Desk is where you talk to one orchestrator: you send it work in its chat, it hands the work to workers and reports
back, and it brings you what needs you.

Every Desk's orchestrator runs as the bridge's own `claude -p`, never as an agent in a herdr pane, and only on
your Claude subscription: the bridge refuses API-key billing. **Start** on its Desk starts it, resuming its
session; then it runs until **Stop**, a bridge restart resumes it, and a crash restarts it (after a fourth within
ten minutes it stays stopped, with a warning, until **Start**, which resumes its session,
**Clear**, which begins a fresh one, or a bridge restart, which resumes it as it would a running one).

It has no herdr pane and no terminal: on the PC, open the same Desk in a browser.

## The chat {#chat}

The Desk is a chat with its orchestrator: while it works on a reply, a bubble with three dots at the end of the chat
says what it is doing (`thinking…`, `compacting…`, or the tool it runs, such as `agent_read`), and goes once the turn
ends, is interrupted or stops. **■** at the bubble's end interrupts it (and brings the message you just sent back into
the composer, to fix and send again); the bubble keeps one width, so ■ stays in place as the text changes. Messages go out also while it works, and its questions get an answer panel
(which can wait: [Questions](#questions)).

- In a chat (a Claude pane's or a Desk's), scrolling up from the newest message shows a
  **↓** at its bottom right, with a dot once new messages arrive; tapping it scrolls back to the
  newest message, and the chat follows new ones again.
- On a Desk, a tap on a message (on a PC a right click, or the ↩ in its top-right corner) offers **Reply**: the
  composer shows a line of that message (✕ cancels it), and what you send starts with it as a quote, so
  the orchestrator knows what you answer. A reply shows that line on top of its bubble; tapping it
  scrolls to the message. The same menu has **Copy** (the whole message), the only item on a dim `[yoicks]` line.
  On the orchestrator's messages it also has **Add to to-do**: it sends the orchestrator that message's line
  (`> Add to to-do: …`) right away, and the orchestrator puts what the message leaves to you (a pick among the options it
  gave, a PR to merge) on the [to-do list](#todos), with its link or worker, and says what it added, or that there is nothing.
  Its bubble shows that message on top, as a reply's does.
  On a phone a long press selects words as anywhere else, to copy a part of a message.
- On a Desk, the folder button beside **+** says which repository your next message is about: **Any** (the
  orchestrator chooses, as without it), one of the Desk's own list (its **Repositories** in Settings → **Desks**), or
  one its agents are working in now (each shown by its name and its path from `~`, a long path cut in the middle; all
  of it on hover; **Edit this Desk's repositories…** at the bottom opens Settings on that Desk's **Repositories**). The one picked shows above the composer (✕ drops it), and what you send carries
  it as a line, `> Repository: <path>`, after any reply line: the orchestrator does that message's work there. It is
  for that one message: once sent, it is Any again. The chat shows it as a small line over your words. A repository
  of another Claude account is refused by the orchestrator's tools, as any directory of another account is.
- When a Desk's reply leaves an obvious next message (a go-ahead, "merged" once a PR waits for you, a pick between
  options it named), up to three of them show as buttons over the composer. A tap sends that one as written (after any
  reply line and repository, as a message you type); the pencil beside it puts it into the composer instead, after any
  draft, to change first. They are for the latest reply only, go once you send anything, and hide while the Desk works. The orchestrator writes
  them at the end of its reply in a hidden block (`<!-- suggest` …), which the chat never shows: one block for the
  whole reply, even one shown as several messages (should it write more, the last block's show). It adds none when the
  next step isn't obvious, nor with a question (that one has its answer panel).
- An orchestrator posts one message per topic: two workers' reports, or two questions that have nothing to do
  with each other, arrive as two messages even when it writes them in one turn, so a **Reply** quotes just the
  one you answer. (Its bundled rules have it write a line of `---` between the topics, a blank line before
  and after it, and the Desk's chat shows each part as a message of its own, with its own Reply, Copy and
  time. A `---` written that way is therefore never a horizontal rule in a Desk's chat; `***` still draws
  one inside a message.)
- A message the orchestrator posts about particular workers starts with a hidden line naming them by their herdr names,
  `<!-- thread <name>[, <name>…][: <summary>] -->` (or its [topic](#topics) first: `<!-- topic <slug> (<name>, …): … -->`), which the chat never shows. Further down a message, such a line (or
  any other line that is an HTML comment alone, outside a code block) is hidden too, and names no one. With a summary, or naming several
  workers, the message shows them on top: each worker's name, its dot in its status now (a ring once it is gone; a tap
  on the name opens the worker's [thread](#threads)), then the summary on one line (in full where it is all the message says). A message about one worker without a summary reads as any other.
  By default nothing leaves the chat: every message shows in full (on a PC the chat can [collapse](#threads) it). Its bundled rules have the orchestrator write, in its place,
  a topic line on each message about a piece of work, `<!-- topic <slug>[ (<name>, …)][: <summary>] -->`: a short English
  slug it keeps for that work while its workers change (a mock's worker, then the backend's, then the frontend's), the workers
  it is about by their herdr names (none for its plan), and a summary of one short line in your language for what you must
  know (a result, a PR opened, merged or deployed, a worker waiting on you, anything you must decide or do), without one
  for a small follow-up; a message about no work in particular has none. A thread line, as older rules wrote, still reads. A line whose names can't be herdr names (a space or a
  capital in one, a full-width `：` after it) names no worker: its words show on top instead, in full.
- **■** on a Desk (shown while it works) interrupts the turn and brings the message you just sent back into the
  composer, with its reply line, its repository and images, so a slip of Enter or a typo is fixed and sent again. It is your last
  message, when no turn has ended since you sent it (so nothing comes back for a turn a `[yoicks]` line began, unless you wrote into it). A draft already in the
  composer stays: the message goes after it. In the chat the message it cut short says
  `interrupted` after its time, in the time's own small dim letters (`08:53 · interrupted`), and the last thing the
  orchestrator had said in reply to it `cut off`; their bubbles are a shade lighter, no more. Where no such message sits right over the cut (tools ran in between, or a `[yoicks]` line began the
  turn), a dim `interrupted` line marks the place. The orchestrator still has the first message in its session, and
  reads the second as its correction.
- A message you send shows in the chat at once, also while the orchestrator works, in the order sent. One sent
  during a turn waits until Claude Code takes it in (at its next tool call, or once the turn ends). Until then its
  bubble is a darker blue, with a small clock and `Waiting — the Desk reads it after its current step` under it, and no
  time yet. Once it is read, that line goes and the bubble is as any other, with its time (a screen reader hears
  `Read by the Desk`, once). Should the orchestrator end before taking it in (a crash, **Stop**, **Clear**, a restart
  of the bridge), it says `Not sent` in orange, with **Resend**, **Copy** and **Dismiss** beside it; it stays until you
  resend or dismiss it, across restarts too.
- A Desk's chat shows when each message was sent (your local time; the day too when it isn't today). The
  time is the one Claude Code recorded in its transcript, so a reload or a restart keeps it.
- A code block in a message (a chat's, a Claude pane's too) has a copy button at its top right. As with the ↩,
  a PC shows it while the pointer is over the block (or the button has the keyboard's focus); a phone shows it once
  you tap the block (that tap opens no menu; a touch elsewhere hides it again). Otherwise it covers none of the code. It copies
  the block's text as written, without the language name after its opening ```` ``` ````, and shows a check for a
  moment. It works over plain HTTP too, where the browser has no clipboard API.

### Topics {#topics}

A Desk's chat can show one topic at a time, in place: what was said about one piece of work, by you and by the
orchestrator, the composer as ever.

- A message about a piece of work may start with a hidden line naming its topic, a short slug, then the workers on it,
  `<!-- topic <slug> [(<name>, …)][: <summary>] -->`, read as a `thread` line is (its workers and summary on top). A
  `thread` line's workers are topics too: each the topic a `topic` line last put that worker under, else its own name.
- In the chat, such a message shows its topic first on top, a chip, `# <slug>`. A tap on it shows only that topic; a tap
  on it again, **Show all ×** over the chat or Escape shows everything.
- What you send while the chat is filtered goes under its topic: **→ # <slug>** shows above the composer (its × sends
  that one message without it), the message carries it as a line, `> Topic: <slug> — <its latest summary>`, after any
  reply line, and the orchestrator answers under that topic. The chat files it there at once and shows `# <slug>` as a
  small line over your words.
- Your other messages are not tagged: the chat files them. One quoting an agent or a to-do item of a worker goes to that
  worker's topic, a reply to the topic of the message it quotes, and any other (a wake-up too) to the topics of what
  answers it, each of them where they are several. An answer with no line of its own goes to the topic of the message it
  answers, when that has one. A message no answer has come to yet stays at the end while the chat is filtered (**Not in
  a topic until the Desk replies**) and goes to its topic once the answer comes. Nothing is lost: whatever is filed
  wrong is in the whole chat still.
- While filtered, a bar over the chat says **Showing** `# <slug>`, its workers (a tap opens one, as its name in a
  `[yoicks]` line does) and how many of the chat's messages it shows; in the chat a line, **N messages in other
  topics**, stands for each run of the rest, and a tap on it shows them, dimmed. A worker waiting on you keeps its card in view,
  and a jump to a message filtered out (Show in chat, a row of Recent activity, a reply's quote) shows everything first.
- **Topics ▾** at the right of the top bar on a PC (beside **Collapse threads**, which a filtered chat leaves aside),
  and on a phone **Topics…** in **⋮** or a tap on the topic in the bar, list the chat's topics, newest first, each with
  its workers and its latest summary.
- On a PC a row of [Recent activity](#activity) shows its topic on hover (the post's it reports, else its worker's); a
  tap on it filters the chat to it.
- The filter is the screen's: a reload shows everything again.

### Threads {#threads}

What a Desk's chat says about each worker is also that worker's **thread**, which opens on a PC in a column at the
right of the chat, and on a phone as a sheet over the chat, the whole screen. It is drawn from the same chat (nothing more is read), so it has what this session's chat has.

- **Opening one:** a worker's name in the chat (on top of a message, or in a `[yoicks]` line) opens the thread that
  message is in: when a worker's name was used again for a new job, an earlier message opens the earlier worker's
  thread, which says **ended**. A worker's name on a to-do item opens its latest thread. An agent's row in the Desk's
  column has **Thread** first in its menu and as its first action under a mouse pointer (a square with a pane at its
  right); under the Desk's agents, **Ended today ·** names the workers that ended today, each opening its thread.
  On a PC it opens in the right pane in place of [Recent activity](#activity): the row's Thread again, its
  **← Activity** or Escape goes back to that, and showing another Desk closes it. On a phone the drawer's rows have
  Thread in their menu; its **←** or Back closes the sheet onto the chat as you left it (opened from the drawer of
  Desks, Back shows the drawer again), and its **Screen** opens the agent, whose close brings the thread back.
- **What it has:** the messages the orchestrator wrote about that worker alone, the `[yoicks]` lines about it (its
  start, its status changes, a task sent, its worktree removed, a to-do item of its ticked off or dismissed) and your
  messages quoting it (an **Ask** on its row or on a to-do item of its), in the chat's order. A message about several
  workers is in full in the chat: the thread has a line pointing at it, which brings it into view there (on a phone, closing the sheet). On
  its top, the worker's name and status (or **ended**), its purpose, and while it runs **Screen** (its drawer) and, on a
  PC, **herdr ↗**.
- **What it doesn't:** what a worker waits on you for. Its card stays in the Desk's chat, under its `→ blocked` line
  ([A worker waiting on you](#worker-asks)), and its question on its row.
- **Replying in it:** while its worker runs, a thread has a composer of its own at its foot. What you send there goes
  to the **Desk**, never to the worker itself (that is **Screen**): a message to the orchestrator in its one conversation,
  after the worker's quote, as its row's **Ask** gives it (`> Agent: <name> — <purpose> (pane <id>, <status>)`), which
  the line over the field shows as it will be sent. The quote files your message in the thread, and the orchestrator's
  rules have its answer about that worker, so that goes there too. Sent while the orchestrator works, it waits as any
  message does (**Waiting**, in the thread). A chat collapsing its threads counts it as one more of **N replies**;
  **Also show in the Desk chat** has the chat show it in full too (a line after the quote, which the chat never shows).
  Its draft is the thread's own, apart from the Desk's composer's. While the Desk's question is open it is locked, as
  the Desk's composer is; a thread whose worker has ended has none: write about it in the Desk's chat.
- **Collapse threads**, at the right of the Desk's top bar, makes the chat keep one line per event of a worker's: its
  start (with its purpose) and each message with a summary, each line with the worker's name and status and its time,
  and under it **N replies**, what its thread has after it up to the next such line, with the time of the last one.
  **N replies** (or **Open thread** with nothing after it) opens the thread there, that message outlined; the open
  thread's lines in the chat are marked at their left. Your own messages (but those quoting a worker, an Ask or a reply
  in its thread, unless you asked for the chat too), the orchestrator's about no worker or about several, its
  questions, and a worker waiting on you (its question with it) stay in full. **Show all** (the
  default) brings everything back; this device keeps the choice. A phone always shows everything.

### Recent activity {#activity}

What happened on the Desk, as the bridge noted it, much of it nothing the chat shows (a deploy or a restart, a
worker's end, a snooze, a question you answered in the app, a schedule's run that found nothing). On a PC it is the
right pane beside the chat; on a phone the **Activity** tab of the drawer of Desks, beside **Desk**.

- **What it shows:** newest first, by day, one line an event: its time, an icon in a status's color (green for what
  finished, orange for what waits on you, blue for what began or went out: a start, a PR, a deploy, a schedule that
  woke the Desk; dim otherwise), what happened (a worker's name in bold) and a PR's link (`repo#n ↗`). A schedule's
  runs that found nothing, one after another, are one dim line (`ran 3× since 08:25: nothing new`). A phone's lines
  wrap to two, the link under them. **Earlier ›** at its end reads older ones (the bridge keeps a week, 500 at most).
- **New since you looked:** a line marks where you last looked, and its top says how many came since (on a PC the
  folded strip and a thread's **← Activity** too, on a phone the tab). You have looked once the list has been on
  screen for 2 seconds with the window focused; the bridge keeps that, one for every device. While you look the line
  stays where it was; it moves the next time you come to it.
- **A click on a line** takes the chat to the message it is about and marks it a moment, as a to-do item's **Show in
  chat** does: the `[yoicks]` line the Desk was woken with, the message after a to-do item was added, its question, the
  message a report is in, a plan's too (on a phone the drawer closes first). A line the chat on show has no message for (a
  snooze, a deploy, a schedule that found nothing, one older than the part of the chat shown) does nothing. A worker's
  name opens its [thread](#threads); a PR's link opens the PR.
- **On a PC** a thread opens in its place, and **← Activity** at its top or Escape goes back. **⇥** at its top folds
  the pane to a strip at the window's edge (with the count), which opens it again; this device keeps the choice. Until
  you choose, a window narrower than 1210px starts folded (beside it the chat would keep less than 520px). A thread
  opened while it is folded opens it. The pane is the thread's width, and its edge resizes both.

## Its status bar and ⋮ {#menu}

Its status bar (on a PC its top bar) shows its usage (`5h · 7d · fable · ctx`; then each per-model weekly limit the
account has, by its model's name, as Fable's; a tap on it lists when each limit resets: the time left and the clock
time; the limits stay across a bridge restart and a Clear until each resets), the model it runs on (a pick from Claude
Code's `/model` list switches it between turns, or for its next start) and what went wrong (with **■ Interrupt** or
**Clear** where one of them helps).

Its **⋮**, there only while it runs, is the menu of its conversation: **Compact…**, **Reload rules** (only while it
runs on a [`local.md`](./orchestrators#rules) from before the file changed), **Clear (fresh session)…** and **Stop…**.

**Compact…**, between turns, runs Claude Code's `/compact` in place; an optional focus says what the summary should
keep. The session goes on from the summary: the bubble at the end of the chat says `compacting…`, and where it cut
the conversation the chat has a divider, `Compacted · context 64% → 12%` (`Compacted automatically` for Claude Code's
own; the context once Claude Code has said it, kept with the session), or `Compaction failed: …` in orange with why. The
chat keeps them: scrolling back, they show where the Desk's memory of the conversation was summarized. From 70% of the
context in use, the ctx turns orange and a small orange dot marks the ⋮: a suggestion only (Claude Code compacts by
itself near the limit).

## Questions {#questions}

When the orchestrator asks you to choose, its Desk shows an answer panel above the composer, and its
turn waits there: the composer is locked, and whatever would wake it (a worker that finished, a merged
PR, a to-do item you ticked off) waits behind the question. Answer it, press **Chat about this** to
write about it instead, or leave it for later:

- **Answer later** puts the question off. The orchestrator is told it is deferred (neither answered
  nor refused): it goes on with whatever doesn't depend on the answer, and the composer is free again.
  The question stays above the composer as a line (`⏳ Later: …`) and still counts in Needs you.
- You needn't be there for that. When something wakes the orchestrator and its question has been
  open for a minute or more, the bridge puts the question off for you, the same way: its news never
  stands behind a question you aren't at. Within that first minute the news waits instead, so an
  answer given right away spares the orchestrator a turn that went on without it. If you are at
  the panel just then, it stays open as it is, and your answer still goes through.
- Tap the line to answer whenever you like. The answer goes to the orchestrator as a message of
  yours quoting the question (`> Question: …`, your answer under it), and it acts on it then.
  **Dismiss** drops the question unanswered and tells the orchestrator no answer will come.
- While another question is open, one put off waits as its line: answer the open one (or put it
  off) first.

Several questions asked at once come one at a time, a step for each above them (its short header, ticked once it has
an answer): **Back**, or a tap on a step, returns to an earlier one to change its answer, and no answer is sent
before the last question has its own.

Questions put off stay across Stop and a bridge restart, as the session does; **Clear**, a fresh
session, drops them.

## A worker waiting on you {#worker-asks}

A worker blocked on you has a card in the Desk's chat, under the latest `[yoicks] <worker>: … → blocked` line about it,
until it moves on. A worker of the Desk's account that no such line names (one you started by hand, say) has its card at
the end of the chat, and so does one whose line the chat no longer has (after a **Clear**, in a fresh session). A card
shown at the end stays there until the worker moves on, even if a line about it comes in later.

- **Its questions** (Claude Code's AskUserQuestion, read from the worker's transcript): closed, the card says who asks,
  how many questions and their headers, and the first one. **Answer…** opens it in place: a step for each question
  (ticked once it has an answer) and, for several, a last one, **Review**; every option with its description. A tap on
  an option goes on to the next question (the only one's is sent at once); a question taking several answers has boxes to
  tick and **Next**. **Type something** is a field of one line (Enter, or a phone's return key, goes on). A question with
  previews shows the picked option's preview, as text, and a field for notes on it. **Review** lists the answers, each
  with **Edit**; **Send answers** sends them all, and the bridge types them into the worker's dialog, reading its screen
  before each key. ▴ closes the card; what you gave stays in it until the worker moves on.
- **Chat about this** answers none of them: the worker declines the questions, and once its turn has ended it gets what
  you wrote there (the worker, not the orchestrator).
- While the card is open, its head (the worker, the steps, the question) stays at the top of the chat and **Back** /
  **Next** at its bottom as you scroll; on a phone with the keyboard up, the head takes a line each. Opening it stops the
  chat from following new messages (the ↓ brings that back), so nothing carries the card away while you answer.
- **A permission** (a command to run, a file to edit), or a question read off the screen alone (a Codex worker, a
  transcript not on this PC), has its card always open: the prompt as the screen shows it, and each answer one key
  gives. A permission's **No** opens a field: what you write there goes to the worker after the No.
- If the screen changed before your answer was typed (you answered on the PC, another question came), the card says so
  and shows the question again, at the one it stopped at. **Screen** (on a PC also **herdr ↗**) answers anything else.
- **From elsewhere:** the worker's row in the Desk's column (under **Waiting on you**) has its first question and
  **Answer…** ([its row](./app#menu)), and its [thread](#threads) a line, **Waiting on you · Answer in the chat**, never
  a second card. Either brings the chat to the card, opens it and outlines it for two seconds (on a phone the drawer of
  Desks, or the thread's sheet, closes first).

## Waking the orchestrator {#wakes}

An orchestrator is woken by the bridge, with messages whose text is built in:

- `[yoicks] <worker>: <from> → <to>` when a worker it prompted finishes or stops for an answer.
  Several within 3 seconds come as one message. A turn the worker takes up on its own (a
  background task, you in its pane) wakes it once that end has held for 10 seconds.
  Under the latest one saying a worker is blocked, while it still is, the chat shows a card of what it waits on, to answer
  there: [A worker waiting on you](#worker-asks).
- `[yoicks] <worker>: ready, task not sent` once a worker that was stopped at a question when it
  started is ready for its task.
- `[yoicks] <worker>: it never started on the text …` when a task told delivered turns out not to
  have been taken up (herdr said so late) and Enter pressed again didn't start it either: its input
  box is cleared, so the orchestrator can send it again.
- `[yoicks] <worker>: no longer running` when a worker it prompted is gone in the middle of its
  turn (it crashed, or its pane was closed).
- `[yoicks] to-do done by the user: <text> (<worker>, <url>)` when you tick an item off its to-do
  list (only while it runs).
- `[yoicks] to-do due: <text> (id <id>, <worker>, <url>)` when an item of its to-do list comes due, for it to check
  before you are reminded ([The to-do list](#todos)).
- `[yoicks] to-do taken off, its PR was merged: <text> (<worker>, <url>)` (or `closed unmerged`) when a PR's item
  comes due and its PR is no longer open.
- `[yoicks] deferred question dismissed by the user, no answer will come: <question>` when you
  dismiss a question you had put off.
- `[yoicks] restarted while you were working; check overview.` after a restart in the middle of a
  turn.

While the orchestrator's own question is open, these wait in the bridge. Once the question has been
open for a minute, the bridge puts it off, as **Answer later** on the Desk does, and delivers them
([Questions](#questions)). Neither time can be configured.

What it does when woken comes from `rules.md`, and from your `local.md`.

## The to-do list {#todos}

The orchestrator keeps a to-do list for you (its `todo` tool), under "Needs you" on its Desk: what only you can do,
such as a PR to merge, a login or a decision you still owe it, each checked and reminded once when it comes due. A PR's link shows
its repository and number (`herdr-yoicks#250 ↗`), any other link its host. You can have one added too: **Add to to-do** in the menu of one
of its messages (above).

Under its text an item has a short note, dim: why it is there or what is to be decided, so the list alone tells you what
it was about. The row shows two lines of it (all of it on hover, and in the sheet a long press opens); an item without
one, such as one added before notes, shows its text alone.

An item that comes due isn't reminded as it was written days ago. A PR's item has its PR looked up first, with
your `gh`: merged or closed, the item is taken off without a reminder, and the orchestrator is told, so it can take
the next step (a deploy, say). Any other item wakes the orchestrator, which checks it is still current: it leaves it
as it is, rewords it, puts it off to later, or takes it off. You are then reminded of it as it reads, or not at all
once it is off. If the orchestrator does none of these within about 5 minutes, you are reminded of it as it was. A
stopped Desk checks nothing: you are reminded of its items as they are when they come due.

At rest an item shows only what it is: no button at its end. With a mouse, an item under the pointer (or focused from the
keyboard) shows **✓**, which ticks it off as **Mark done** does, and **⋯** (its menu) at the right end of its first
line, over the text, so nothing moves: the same small buttons, at the same place, as an agent row's. A touch
screen has no hover: there each item has a **○** at its left instead, and a tap on it ticks the item off. Which one you
get follows the pointer, not the screen's width. On a touch screen a finger does more:

- **Swipe right** past about a third of the item: **Done** shows under it as you go, turning solid once letting go ticks
  it off.
- **Swipe left**: **Snooze**, **Dismiss** and **More** (the sheet below) come out under it, and stay until you tap one,
  the item, or anywhere else. **Snooze** shows Snooze's choices (below) right under the item, with ✕ to cancel.
- **Press and hold** (half a second, without moving): a sheet from the bottom with all of the item's actions, the menu's
  below. Cancel, or a tap above it, closes it.
- Moving up or down is the list's scroll: a swipe only starts when the finger goes clearly sideways.

A tap or a click anywhere else on an item opens its menu:

- **Mark done** ticks it off and tells the Desk, which takes up what follows (a stopped Desk isn't told).
- **Dismiss** drops it undone: the Desk is told it isn't needed, so it takes no next step from it and doesn't add it
  again unless you ask (a PR's item dismissed is no merge, and that PR isn't watched any more).
- **Snooze…** puts it off to later. Its choices open right under it, the menu (or the sheet) staying open: in 1 hour,
  in 3 hours, this evening at 18:00, tomorrow at 09:00, or **Pick a date & time…**, a day and a time of day of your own,
  24-hour (`18:30`; `1830` works too). Each preset shows the day and time it comes to, and before 05:00 "tomorrow
  morning" is that same morning's 09:00, as it is to someone still up. With a keyboard the arrows go on into them, and
  Escape closes the menu, back on the item. Snoozed, it waits under Later, out of the Needs you count, until then, and
  comes due again (checked as above; the Desk isn't told of the snooze).
- **Show in chat**, on a running Desk, takes the chat to the post the item came from and marks it a moment: the
  orchestrator's post of the turn that added it, or, for one you added with **Add to to-do**, the post you added it from
  (closing the drawer of Desks on a phone; on a PC whose chat collapses its threads, the post's thread opens at it). It
  is there only while the chat has that post, so not for an item older than
  the chat's start (a Clear's new session) or added before items kept where they came from.
- **Ask the orchestrator**, on a running Desk, quotes it (with its id) in the composer, to ask the orchestrator about it.

Done, Dismiss and Snooze don't take effect at once: for 5 seconds the item's row says what you did (`Done: …`,
`Dismissed: …`, `Snoozed until Sun 11/29 09:00: …`) with **Undo**, and only then does it go to the bridge. Undo puts the
item back as it was and sends nothing, so the Desk is never told of a done you took back. The counts (Needs you, the
number on the Desk's square) leave the item out at once, and count it again at Undo or if the request fails. Closing the drawer or
switching Desks meanwhile doesn't cancel it; closing the app does.

What decides what about it:

- **Built in:** the `todo` tool, the list under **Needs you** on the Desk, keeping it across Stop,
  Clear and restarts ([in its Desk's directory](../reference/files#desk-dirs)), when an item comes due its PR looked up
  and the orchestrator woken to check it, then one reminder (about 5 minutes after it at the latest), and
  waking the orchestrator when you tick an item off (a stopped one isn't told).
- **The bundled rules** say what goes on it: what only you can do, such as a PR to merge, a login or
  a decision you owe; never a blocked worker or its own question (open or put off), which the Desk shows anyway. They
  also say what an **Add to to-do** adds, and that each item gets a note.
- **Your `local.md`** can add to that.
- **You** tick items off on the Desk.

### To-do watch {#todo-watch}

- **Built in:** the **To-do watch** template a new schedule can start from, and `yoicks todo-status`, which its check
  runs: it wakes the Desk when a PR on its to-do list is merged, closed or no longer ready to merge, or an item's worker
  ended. Nothing watches GitHub until you add one (`pr_watch` is no longer read).
- **You:** that schedule, on each Desk that should be watched, and its instruction, which says what the Desk does
  then, after a merge too ([Schedules: To-do watch](./schedules#todo-watch)).
- **After a merge:** a deploy is always your rule (that instruction, or the Desk's `local.md`), never Yoicks's.

## On a phone and on a PC {#layout}

Opening the app lands on a Desk: the one used last (`#/desk/<name>`), else the first running, else the first
configured; an agent opened from a notification while the app was closed closes to that Desk. With none configured
there is still one Desk, named `default`, on the default Claude account: a first open of the app shows it, stopped,
with a line on what a Desk is and **Start**.

- **Its screen:** its chat with only the dialogue (tool calls hidden; while it works, a bubble at its end says what it
  is doing, with ■), beside the Desks and the Desk's column: what needs you there and its Claude account's agents
  (orchestrators aren't listed among them).
- **On a PC** a narrow rail at the far left lists the Desks: each a square with its name's first letter (its
  name under it), what waits on you there as a count on its corner and its status as a dot; a click opens the Desk,
  and **+** after the last adds one. At the rail's bottom are the connection's dot and **⚙**. Beside the rail, the
  Desk's column: its name, then what needs you there (its question; its blocked agents, each with its question and
  **Answer…** on its row, see [Agents and panes](./app#menu); its to-do list), then its
  other agents (with their counts: working, done, idle), and last **Other**, the agents no Desk's account has, blocked
  first (a click on one opens its menu, **Open in herdr** first). A Desk's top bar is its own: its status, then, while
  it runs, **Topics ▾**, **Collapse threads**, its usage and model, and **⋮**; its status bar keeps only its warnings. A third column
  at the right of the chat has the Desk's [Recent activity](#activity), or a worker's [thread](#threads) in its place.
  Drag the edge between the Desk's column and the chat, or between the chat and that column, to make either wider or
  narrower (or focus that edge with Tab and press ← or →); a double click puts its width back. This browser keeps the
  widths, the same for every Desk.
- **On a phone** the top bar has the Desk's square at its left (on its corner, what waits on you at the other Desks),
  then its name and status, and at its right **Needs you · n**, what waits on you at this Desk (**To-do · n**, dim,
  while only items due later wait). Either opens a drawer from the left with a PC's two columns: the rail of Desks
  (**+** and **⚙** on it too) and the Desk's column, whose **Activity** tab has its [Recent activity](#activity);
  Other's agents a phone has as their notifications. A Desk picked
  on the rail shows under the drawer, which stays open on that Desk's column. A tap on an agent or a to-do item opens
  its menu there; **Open** shows the agent (closing it goes back to the drawer), **Ask the orchestrator** closes the
  drawer and quotes it in the composer. ✕, a tap on the dimmed chat, Escape and Back close the drawer. Under the top
  bar, the Desk's status bar has its usage and model and, while it runs, **⋮**, then its warnings. A worker's
  [thread](#threads) opens as a sheet over the chat, the whole screen.
