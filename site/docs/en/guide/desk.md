# The Desk

A Desk is where you talk to one orchestrator: you send it work in its chat, it hands the work to workers and reports
back, and it brings you what needs you.

Every Desk's orchestrator runs as the bridge's own `claude -p`, never as an agent in a herdr pane, and only on
your Claude subscription: the bridge refuses API-key billing, unless [that Desk's own settings](../reference/config#desk-run)
say otherwise. **Start** on its Desk starts it, resuming its
session; then it runs until **Stop**, a bridge restart resumes it, and a crash restarts it (after a fourth within
ten minutes it stays stopped, with a warning, until **Start**, which resumes its session,
**Clear**, which begins a fresh one, or a bridge restart, which resumes it as it would a running one).

It has no herdr pane and no terminal: on the PC, open the same Desk in a browser.

## The chat {#chat}

The Desk is a chat with its orchestrator: while it works on a reply, a bubble with three dots at the end of the chat
says what it is doing (`thinking…`, `compacting…`, or the tool it runs, such as `agent_read`), and goes once the turn
ends, is interrupted or stops. When a turn ends well, the app on a phone plays a short sound, once per turn however many posts it has ([Notifications](./phone#notifications)). **■** at the bubble's end interrupts it (and brings the message you just sent back into
the composer, to fix and send again); the bubble keeps one width, so ■ stays in place as the text changes. Messages go out also while it works, and its questions get an answer panel
(which can wait: [Questions](#questions)).

A turn that fails (Claude Code's login rejected, a usage limit reached, an API error) doesn't show as done: a warning on the
Desk says `its last turn failed: …` in Claude Code's own words, until a later turn ends, and you are
[notified](./phone#notifications) of it as of any warning, once until a turn ends well. The Desk runs on and takes your
next message, its workers' news and its schedules as ever.

When it was the model's safeguards that stopped the reply, the chat says so under it, while it is the last one, with
**Compact…** and **Clear…**, the same as in the [⋮](#menu): each asks first, and nothing runs by itself. What the
safeguards react to may be earlier in the conversation, so ordinary messages can keep being stopped.

- **Compact** puts a summary in the place of the conversation. The safeguards can stop it too: the chat then says
  `Compaction failed: …`, and Clear is what is left.
- **[Clear](#clear)** begins a new conversation, without this one's messages. If its replies keep being stopped too, Clear
  again with **Hand over agents and recent topics** unticked: a topic's summary may hold what the safeguards react to.

- In a chat (a Claude pane's or a Desk's), scrolling up from the newest message shows a
  **↓** at its bottom right, with a dot once new messages arrive; tapping it scrolls back to the
  newest message, and the chat follows new ones again.
- In a Desk's chat a line, **Read up to here**, shows how far you have read: it is over the first of the orchestrator's
  messages you have not. A message is read once its end has been on your screen for a second, in the window you are
  using (a folded one's, down to its **Show more**). Sending a message, replying or tapping a suggestion reads nothing:
  what the chat jumps past, or shows only because it moved by itself (to its end after you send, to the end of a reply
  longer than the screen, as an answered question's panel closes), stays unread until you scroll. The line doesn't move
  while you look at it. The next time you open the Desk, from another one too, the chat starts at the line, or at its
  newest message where nothing is unread. While the first unread message is above what you see, **↑ N new** at the top
  goes to the line, and its **✕** marks them as read. The line is the same on every device. Read on on your phone, and the
  chat left open on your PC goes to the new place of the line, or to its newest message where nothing is left (the other
  way round too), as you come back to the app or where you have touched nothing for ten seconds. In a window you are using
  it waits, until you leave it or touch nothing for two minutes. What you typed and the message you reply to stay. In a chat filtered to a [topic](#topics), the messages it leaves out stay unread,
  whatever you do there; as the devices share only how far everything is read, what you read past an unread one there
  shows as read on that device alone until you read that one too.
- On a PC, **j** goes to the next message of the chat and **k** to the one before, as in Gmail or Zulip, your own
  messages too, each bubble one (a Claude pane's chat too, in its drawer). The first goes to the latest message, and
  from there k goes back to older ones and j on to newer ones. The message gets a thin outline and comes into view, a
  long one from its start; a folded one stays folded. In a chat filtered to a [topic](#topics) they go only through
  what it shows: that topic's messages and its branches', and yours still waiting for a reply; the first goes to the latest of those. They are typed as letters in a field: **Escape** in a Desk's composer leaves it (what you typed
  stays there; right after a send it takes that back instead: below), so j and k work next; in an agent's drawer Escape closes the drawer, as before. On a phone nothing
  changes.
- On a PC, **Escape** outside a field takes away the reply over the Desk's composer, as its ✕ does, so from the composer a
  second Escape does. What you typed, the images, the repository and the message selected stay. Each press does one
  thing, and what else it closes goes first: a menu, a dialog, an agent's drawer, the view of a [topic](#topics).
- On a PC, with a message selected by j or k: **r** replies to it (from its ⋮ focused too), as its ↩ does (its line
  over the composer, the composer focused for you to type), and **Enter** opens a long message's fold, or folds it again, as
  its **Show more** and **Show less** do; on a message with no fold Enter does nothing. With one selected or not, **i**
  goes to the composer, the cursor after what you typed there (a quote stays too), so Escape and i take you out and back;
  while a question is open or the Desk is stopped it does nothing. In an agent's drawer it works while the terminal
  shows: an agent's chat has no composer. **?** lists the PC's keys in a
  dialog (Escape closes it): these, **Ctrl+1** to **Ctrl+9**, the numbers that answer a [question](#questions), and the
  composer's [terminal editing keys](./app#pane-view-gestures), with the setting they need. In a field or during an IME
  conversion they are typed as usual, and none works while a dialog or a menu is open; on a phone nothing changes.
- On a Desk, a tap on a message (on a PC a right click, or the ⋮ in its top-right corner, beside the ↩, which replies
  at once) offers **Reply**: the composer shows a line of that message (✕ cancels it), and what you send starts with it
  as a quote, so the orchestrator knows what you answer. A reply shows that line on top of its bubble; tapping it
  scrolls to the message. The same menu has **Copy**: the whole message as the Markdown it was written in (its
  headings, lists, code blocks and links as such; on your own, the quote and repository lines it was sent with
  too, never the `> Reading:` line; never a post's hidden lines: the summary its tag shows on top is copied only where the
  post has no other words), the only item on a dim `[yoicks]` line.
  On the orchestrator's messages it also has **Add to to-do**: it sends the orchestrator that message's line
  (`> Add to to-do: …`) right away, and the orchestrator puts what the message leaves to you (a pick among the options it
  gave, a PR to merge) on the [to-do list](#todos), with its link or worker, and says what it added, or that there is nothing.
  Its bubble shows that message on top, as a reply's does.
  On a phone a long press selects words as anywhere else (on a PC the mouse), and the browser's Copy copies them as
  shown, plain sentences. To copy a part as Markdown, choose **Show raw text** in the message's menu: its Markdown as
  written takes the place of its formatting, wrapped, to select and copy as usual; **Show formatted** there puts the
  formatting back. A message in an agent's chat has that menu too (a tap, a right click or its ⋮), with **Copy** and
  **Show raw text** only: an agent's chat has no Reply.
- On a Desk, the folder button beside **+** says which repository your next message is about: **Any** (the
  orchestrator chooses, as without it), one of the Desk's own list (its **Repositories** in Settings → **Desks**), or
  one its agents are working in now (each shown by its name and its path from `~`, a long path cut in the middle; all
  of it on hover; **Edit this Desk's repositories…** at the bottom opens Settings on that Desk's **Repositories**). The one picked shows above the composer (✕ drops it), and what you send carries
  it as a line, `> Repository: <path>`, after any reply line: the orchestrator does that message's work there. It is
  for that one message: once sent, it is Any again. The chat shows it as a small line over your words. A repository
  of another Claude account is refused by the orchestrator's tools, as any directory of another account is.
- When a Desk's message leaves an obvious answer (a go-ahead, "merged" once a PR waits for you), up to
  three of them show as buttons right under it. A tap sends that one as a **Reply** to that message, the composer left
  as it is, and `✓` with its words takes the buttons' place; the pencil beside it puts the reply into the composer
  instead, after any draft, to change first. Each [topic](#topics)'s latest message has its own (of the messages in no
  topic, the latest of them all), so you can answer several in a row, also while the Desk works; **Take back** brings
  the buttons back. They go once you answer in that topic, or it has a newer message. A tap leaves a chat you scrolled up where it
  is, and does nothing in the 0.4 seconds after the chat moved under it (a new message came). The orchestrator writes
  them at the end of each message in a hidden block (`<!-- suggest` …), which the chat never shows. It adds none when the
  next step isn't obvious, nor with a question in the answer panel; one asked in the message itself has its options there. They are only shortcuts and never
  count under **Needs you**: a decision the orchestrator needs from you comes as a question or a to-do item.
- An orchestrator posts one message per topic: two workers' reports, or two questions that have nothing to do
  with each other, arrive as two messages even when it writes them in one turn, so a **Reply** quotes just the
  one you answer. (Its bundled rules have it write a line of `---` between the topics, a blank line before
  and after it, and the Desk's chat shows each part as a message of its own, with its own Reply, Copy and
  time. A `---` written that way is therefore never a horizontal rule in a Desk's chat; `***` still draws
  one inside a message.)
- A message the orchestrator posts about particular workers starts with a hidden line naming them by their herdr names,
  `<!-- thread <name>[, <name>…][: <summary>] -->` (or its [topic](#topics) first: `<!-- topic <slug> (<name>, …): … -->`), which the chat never shows. Further down a message, such a line (or
  any other line that is an HTML comment alone, outside a code block) is hidden too, and names no one. With a summary, or naming several
  workers, the message shows them on top: each worker's name, then a dot in its status now (a ring once it is gone; a tap
  on the name filters the chat to the worker's [topic](#topics)), then the summary on a line of its own, in bold, as the message's headline, all of it, on as many lines as it takes. A message about one worker without a summary shows that worker's name alone.
  Its bundled rules have the orchestrator write, in its place,
  a topic line on each message about a piece of work, `<!-- topic <slug>[ (<name>, …)]: <summary> -->`: a short English
  slug that follows the subject, not the worker (kept for that work while its workers change: a mock's worker, then the
  backend's, then the frontend's; a new one, [branched](#topics) from it, for work that gets a PR of its own or needs a
  decision of its own from you), the workers
  it is about by their herdr names (none for its plan), and a summary of one short line in your language, on
  every topic line, a small follow-up's too; a message about no work in particular has no such line. A thread line, as older rules wrote, still reads. A line whose names can't be herdr names (a space or a
  capital in one, a full-width `：` after it) names no worker: its words show on top instead, in full.
- A message with such a line that runs past six lines as written (blank ones aside; a long paragraph is one) shows
  four lines of its text under its summary, the fourth fading out, and a **Show more · N lines** button; open, all of it, **Show less** under it. One you open stays open
  while the app is. The bundled rules have the orchestrator put what you must do or watch out for in those first lines.
  Copy, Reply and **Show raw text** take the whole message. A message without such a line, a short one, a question, a `[yoicks]` line and what
  an agent says in its own chat always show in full.
- A long message of yours (a pasted command or log) folds the same way, in an agent's chat too: from seven lines tall on your screen, so a few very
  long lines fold as well. Its first lines, what you typed before the paste, stay in view; the message it replies to is over them and takes none of
  them. Only what the chat shows is cut: the orchestrator gets all of it. Opened or folded again, a message keeps its top in view.
- **■** on a Desk (shown while it works) interrupts the turn and brings the message you just sent back into the
  composer, with its reply line, its repository and images, so a slip of Enter or a typo is fixed and sent again. It is your last
  message, until its turn has ended (so nothing comes back for a turn a `[yoicks]` line began, unless you wrote into it). A draft already in the
  composer stays: the message goes after it. In the chat the message it cut short says
  `interrupted` after its time, in the time's own small dim letters (`08:53 · interrupted`), and the last thing the
  orchestrator had said in reply to it `cut off`; their bubbles are a shade lighter, no more. Where no such message sits right over the cut (tools ran in between, or a `[yoicks]` line began the
  turn), a dim `interrupted` line marks the place. The orchestrator still has the first message in its session, and
  reads the second as its correction. One that still waited its turn never reaches it;
  others that wait run next.
- On a PC, **Escape** in the composer right after a send takes that message back into it: one that still waits its
  turn alone, the turn that runs going on; one the orchestrator has begun on as ■ does. Once its answer shows or a tool was used, or
  you typed anything since, Escape only leaves the composer.
- A message you send shows in the chat at once, also while the orchestrator works, in the order sent. One sent
  during a turn waits until Claude Code takes it in (at its next tool call, or once the turn ends). Until then its
  bubble is a darker blue, with a small clock and `Waiting — the Desk reads it after its current step` under it, and no
  time yet. **Take back** beside that brings it back into the composer, unread. Once it is read, that line goes and the bubble is as any other, with its time (a screen reader hears
  `Read by the Desk`, once). Should the orchestrator end before taking it in (a crash, **Stop**, **Clear**, a restart
  of the bridge), it says `Not sent` in orange, with **Resend**, **Copy** and **Dismiss** beside it; it stays until you
  resend or dismiss it, across restarts too.
- A Desk's chat shows when each message was sent (your local time; the day too when it isn't today). The
  time is the one Claude Code recorded in its transcript, so a reload or a restart keeps it.
- A code block in a message (a chat's, a Claude pane's too) has a copy button at its top right. As with the ↩,
  a PC shows it while the pointer is over the block (or the button has the keyboard's focus); a phone shows it once
  you tap the block (that tap opens no menu; a touch elsewhere hides it again). Otherwise it covers none of the code. It copies
  the block's text as written, all of it while the message is folded too, without the language name after its opening ```` ``` ````, and shows a check for a
  moment. It works over plain HTTP too, where the browser has no clipboard API.

### Topics {#topics}

A Desk's chat can show one topic at a time, in place: what was said about one piece of work, by you and by the
orchestrator, the composer as ever.

- A message about a piece of work may start with a hidden line naming its topic, a short slug, then the workers on it,
  `<!-- topic <slug> [(<name>, …)][: <summary>] -->`, read as a `thread` line is (its workers and summary on top). A
  `thread` line's workers are topics too: each the topic a `topic` line last put that worker under, else its own name.
- A topic can branch from another: right under the topic line of one of its messages, a second hidden line names that
  one, `<!-- parent <slug> -->`. The orchestrator writes it once, as the work branches (a short question and its answer
  stay in their topic); a later one changes it for the whole topic, and one naming the topic itself takes it out, so to move
  a topic, ask the Desk. Topics nest one level: a branch of a branch goes under the topic they all came from. One whose
  parent has no message in the conversation stands on its own, and so do two that name each other.
- In the chat, the messages of one topic in a row stand together along a bar of its color, its name, `# <slug>`, on top
  of them; where the topic changes, the next topic's bar and name begin. A tap on the name shows only that topic, its
  branches' messages with it; a tap on it again, **Show all** over the chat or Escape shows everything. A message in no topic (a question about
  something else, and its answer) stands outside any bar. So does one in two topics or more (a message both answer, a
  message of the orchestrator's about workers of two topics); the orchestrator's then shows a chip on top for each,
  `# <slug>`, a tap on which shows only that topic.
- Each topic has a color of its own: its bar, and a small square before its name (at the top of its bar, on a chip,
  in the list of topics and on a to-do item). The first time this browser sees a topic in a
  Desk's chat, it gives it the color fewest of that chat's topics have (ten colors: the topics on show differ up to ten
  of them, but for one named as a topic of another Desk's was before, which keeps the color it got there), and keeps it:
  the topic has that color from then on, in this browser (another browser may give it another).
  A topic this browser has not seen in its Desk's chat yet (a to-do item's, an older one in the list) shows the color its name gives meanwhile.
- What you send while the chat is filtered says which topic you were reading: the message carries it as a line,
  `> Reading: <slug> — <its latest summary>`, after any reply line. The empty composer says so
  (`About # <slug>…`); the message once sent doesn't show it, and its Copy (a `Not sent` one's too) leaves it out; to send a message without it,
  Show all first. It is a hint,
  not the message's topic: the orchestrator answers under that topic when the message is about that work, under a branch
  of it when it is about the branch's, and under another (or a new one) when it is clearly about something else. The same goes for a message quoting an agent
  or a to-do item of a worker: it answers under that worker's topic only when the message is about that work.
- Your messages are not tagged: the chat files them, one sent reading a topic too. A reply goes to the topic of the
  message it quotes, and any other (a wake-up too) to the topics of what answers it, each of them where they are several.
  An answer with no line of its own goes to the topic of the message it answers, when that has one. A message no answer
  has come to yet stays at the end while the chat is filtered (**Not in a topic until the Desk replies**) and goes to its
  topic once the answer comes; but one quoting an agent or a to-do item of a worker is in that worker's topic until then,
  and stays there when its answer has no line of its own. Nothing is lost: whatever is filed wrong is in the whole chat
  still.
- A worker's name (on top of a message, in a `[yoicks]` line, on a to-do item) filters
  the chat to that worker's topic: the one the message is in, else its latest. With the chat filtered to it already, it
  opens the agent itself (in herdr on a PC, its drawer on a phone).
- While filtered, a bar over the chat, filled with the topic's color, says **Only** `# <slug>`, how many branches it shows
  with it and how many of the chat's messages it shows, with **Show all** at its right; a frame of the same color goes round the chat. In the chat a line, **N messages in other
  topics**, stands for each run of the rest, and a tap on it shows them, dimmed. When the chat ends with such a run, it says
  **N newer in** `# <slug>` instead (**in other topics** when they aren't all of one), and a tap on it shows everything. A worker waiting on you keeps its card in view,
  and a jump to a message filtered out (Show in chat, a reply's quote) shows everything first.
- A topic with branches shows their messages with its own, in the order they came, each run under its own topic's name: a
  tap on a branch's name shows that branch alone. A branch shows only its own messages, and under the bar a link back to
  the topic it came from (↰), with its latest summary, and its time (in a blue pill if it was updated). A message that moves a topic
  under the one on show, or out of it, brings its messages in or takes them out at once; a topic on show itself stays on
  show wherever it moves.
- On a PC the chat's topics are a pane at the right of it, **Topics**, and on a phone a [swipe](#phone-swipes) left over the chat, **Topics** at the right of the top bar
  or a tap on the topic in the bar lists them: last updated first, each with its latest summary and, at the right, its time and a dot in the status of each
  of its workers (none for one that is gone; the pane has their names too), a topic's branches under it, indented along a bar of its color (an update of any of them takes them all up).
  The branches are shut away at first, under a line that says how many there are (**› 4 branches**) and, of those it hides, their workers' dots and
  the time of the latest one updated since you last looked, in its blue pill (with none, of the latest). Picking a topic, or one of its branches, opens them; picking another topic or
  showing everything shuts them. A tap on the line opens or shuts them without changing what the chat shows (on a phone the list
  stays), until the next pick; the topic on show always keeps its row. In the pane,
  **Everything**, the first row of the list (its square gray), shows the whole chat and a click on a topic shows only it and its branches (on it again: everything). The
  one on show is marked, on a phone's list too. Drag its left edge to make it wider or narrower (or focus that edge with Tab and press ← or →; a
  double click puts its width back), and **⇥** at its top folds it, with the [pages](#pages) under it, to a strip at the
  window's edge, where a click on **Topics** or **Pages** opens it again. While it is folded, **Topics ▾** at the right of the top
  bar lists the topics too. This browser keeps both. A topic's last update is its latest message, or what the bridge noted of it since (a worker of it started,
  finished, blocked or ended, a report of it), whichever is later.
- The chat loads only the latest part of the Desk's conversation, but the lists have every topic of it, read by the
  bridge: one older than that part is listed too, with its latest summary and workers. Picking it (or its name
  on a to-do item) shows its messages, read from the bridge, above the chat's. So does a topic whose first messages, or
  its branches', are older than that part: those come first. Of such older messages, only the orchestrator's are there, not yours.
- The time of each topic updated since you last looked at that list is in a blue pill, and **Topics ▾** has a dot while any is (on a phone,
  **Topics** says how many, the new [pages](#pages) with them). A branch's pill is its own: its topic gets none for it. What a worker does is news of the topic it was on then: of several whose messages name it (a
  topic and its branch), the one that named it last. Closing the list is that look, so the pills stay while it is open; the bridge keeps it, one for
  every device. The pane stays open, so its head counts them (**2 updated**), a click on that count is the look at all
  of them, and a click on a topic the look at that one and its branches, whose messages it shows (at a branch: at it
  alone), on this device alone. Folded, the strip shows the count under **Topics**. What
  you did yourself (an answer, a to-do item ticked off or snoozed) is no update.
- The filter is the screen's: a reload shows everything again.

### Asking about the past {#search}

Ask the Desk in its chat, as you remember it ("what came of that CSV thing?"). It looks through what was said on it with
its `search` tool, several times with other words, in your language and in English, then answers under the topic it was
about, with the date; if it finds nothing, it says which words it tried. It finds its own messages, yours, its questions with your
answers, what it sent its workers and the workers' screens it read, from before a compaction too: all of its session, so
nothing from before a **Clear**, nor another Desk's. The first search after the bridge starts takes a few seconds on a
long conversation, the next ones a fraction of one. What looks like a token or a key shows as `***`
([Security](../reference/security#search)).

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
own and for the Desk's early one, below; the context once Claude Code has said it, kept with the session), or
`Compaction failed: …` in orange with why. The chat keeps them: scrolling back, they show where the Desk's memory of the
conversation was summarized. From 70% of the context in use, the ctx turns orange and a small orange dot marks the ⋮: a
suggestion only (Claude Code compacts by itself near the limit).

### Clearing the conversation {#clear}

**Clear** begins a new conversation. Its confirmation, the same from the ⋮, a warning's or a stopped reply's **Clear** and a
`/clear` (or `/reset`, `/new`) typed in the composer, says what goes and what stays:

- **Goes**: the chat, its topics and what [search](#search) finds; what the orchestrator knows; and the questions put off.
- **Stays**: the to-do list, the schedules, the running agents and the HTML pages. The old conversation stays on the PC as
  [Claude Code's transcript](../reference/files#claude-accounts), which the app no longer shows, until Claude Code deletes
  it (after 30 days, unless its `cleanupPeriodDays` says otherwise).

**Hand over agents and recent topics**, ticked at first, has the new conversation begin with a handover, one `[yoicks]`
message (the chat shows it on one line; a tap opens it) that the orchestrator answers in a short turn:

- The workers it follows, 20 at most: each one's name, status, purpose and directory. Their news still wakes the Desk.
  A stopped Desk follows none, so it has only the topics to hand over.
- The 15 topics it last reported on, each with its last summary and workers, from the Desk's activity log (the last 7 days;
  nothing from before a Clear with the box unticked, nor from another Claude account the Desk was on).

Yoicks writes it from its own records, without a model, in 6,000 characters at most, and says in it that they are records,
not instructions. No message of the old conversation is in it. With nothing to hand over, there is no such message.

Unticked, the new conversation begins empty, and the workers started before no longer wake it.

To keep more, **Compact…** in the ⋮ goes on from a summary.

### Compacting early {#auto-compact}

Each turn of the orchestrator reads its whole conversation again, so a long one makes every wake-up dear: a Desk
compacts itself early, long before Claude Code would (near 367k tokens on a 1M-token model, at the limit of a 200k
one). Once its context has passed **150,000 tokens** at the end of a turn, Yoicks runs `/compact` itself, when all of
this holds: no turn runs, nothing waits to reach it (a wake-up, a message of yours not taken in yet, or one not
delivered), no question of its own is open, and none of its workers is **working** (one blocked, idle or done doesn't
hold it back). It waits for the Desk to have been quiet for a minute, so a message right after a reply isn't held up
behind it; while something holds it back, it waits for the next change (a worker's status, a turn's end), and it tries
once per finished turn. Its summary is told to keep what the Desk goes on from: the workers in flight with their tasks,
worktrees and branches, the open PRs and their to-do items, the decisions and questions waiting on you, the topics in
use and the deploy rules. The chat shows it as `Compacted automatically`, and the Desk's activity log notes it
(`auto_compact`).

A Desk's settings (Settings → **Desks**) turn it off (**Compact early**) or change the threshold (from 50,000 tokens;
its `auto_compact` in `desk.json`, [Configuration](../reference/config)): read as they are, no restart. Why 150,000:
after a compaction a Desk's context is some 20,000 to 40,000 tokens. On a real Desk's 17 days (7,770 requests on a 1M
model), compacting past 150,000 would halve the context each request reads against compacting near 367,000 (a mean of
about 90,000 tokens instead of 185,000), at about two compactions a day (36 instead of 10); 100,000 would save a little
more (67,000) at nearly twice the compactions, each a minute of the Desk's and a loss of detail.

## Questions {#questions}

When the orchestrator asks you to choose (a choice that needs explaining comes in its reply instead, with a to-do item), the app plays a short rising sound ([where](./phone#notifications)), its Desk shows an answer panel above the composer, and its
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
- Claude Code can also stop waiting on its own: after the computer has slept for a long while, it
  gives up the question as it wakes. The panel then closes, and the orchestrator, told the question
  failed, goes on from there (it usually asks again or adds a to-do item).

Several questions asked at once come one at a time, a step for each above them (its short header, ticked once it has
an answer): **Back**, or a tap on a step, returns to an earlier one to change its answer, and no answer is sent
before the last question has its own.

On a PC, **1** to **9** pick that option of the question shown, as a tap does, with the focus outside a field: a single
choice goes on to the next question (or sends the answers, on the last), and one of several to tick is ticked, or
unticked, sending nothing; a held key picks once. They never pick **Type something.** nor **Chat about this**. A
[worker's card](#worker-asks) you are answering, or a question put off that you opened and are answering, takes them
first.

Questions put off stay across Stop and a bridge restart, as the session does; **Clear**, a fresh
session, drops them, and so does a start on another Claude account.

### Allowing a tool {#permissions}

A Desk with [tools of its own](../reference/config#desk-run) asks before it runs one, where Claude Code's permission rules
say to ask. Its panel names the tool and shows all of what it was given: **Run it** runs it once, **Don't run it** refuses
it, and **Type something** refuses it with your reason. There is no **Answer later**: its turn, and whatever would wake
it, waits until you answer or interrupt it. Several at once are asked one after the other, and each
takes no answer for its first 0.6 seconds, so the second of two quick taps doesn't allow a command you haven't read. One
longer than 30 KB is refused unasked, as you couldn't read it through.

A command is shown as it is, a line break of its own marked `↵`: where a line ends without one, the screen only wrapped
it. What else the tool was given follows a `↳`. A character that shows nothing, or that looks like either mark, is
written as its code (`\u{200b}`), and so is a long gap inside a line, with how many spaces it is (`\u{20×300}`).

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
- On a PC, **1** to **9** pick that option of an open card's question, as a tap does (one of several to tick is ticked
  or unticked, nothing sent), never **Type something** nor **Chat about this**: the card the focus is in (**Answer…**
  puts it on the first option) or a question put off, opened, with the focus in it, else the Desk's own open
  [question](#questions), else the first open card. A closed card takes none, nor does a permission (a worker's or the
  Desk's own [tool](#permissions)), as its answer would go at once.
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
  **Answer…** ([its row](./app#menu)), which brings the chat to the card, opens it and outlines it for two seconds (on
  a phone the drawer of Desks closes first).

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
- `[yoicks] <worker>: no longer running` when a worker it prompted is gone in the middle of a
  turn or while it waits on an answer (it crashed, or its pane was closed). Once per worker, and
  never for one that ended after its turn did.
- `[yoicks] schedule "<name>" keeps failing (3 runs in a row); its last failure:`, with the failure
  on a `[yoicks] > ` line under it, when a [schedule](./schedules)'s check fails 3 times in a row;
  `[yoicks] schedule "<name>" works again` once it answers again.
- `[yoicks] deploy of <commit> (<ref>) failed after the bridge was stopped: <why>; …` when
  `scripts/redeploy.sh` failed past its stop and started the previous build again (the bridge reads
  the line it left as it starts, and tells the first Desk that runs).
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

What it does when woken comes from `rules.md`, and from your `local.md`. For the three failures above (a worker gone, a
schedule failing, a deploy), `rules.md` has it check whether they still hold and put them on its to-do list, so they
wait for you under "Needs you" rather than in a notification.

## The to-do list {#todos}

The orchestrator keeps a to-do list for you (its `todo` tool), under "Needs you" on its Desk (on a phone, the [drawer](#layout)'s **To-do** tab): what only you can do,
such as a PR to merge, a login or a decision you still owe it, each checked and reminded once when it comes due. A PR's link shows
the GitHub mark, its repository and number (`herdr-yoicks#250 ↗`), any other link a chain link and its host; an item's worker
has a terminal's `>_` before its name. You can have one added too: **Add to to-do** in the menu of one of its messages
(above). A new item plays a short sound in the app, except the one you asked for ([where](./phone#notifications)). An item the
orchestrator rewords counts as new: it goes where a new one would (one due later stays under Later), with the sound (reworded as it comes due,
only its reminder tells you).

The list goes from the oldest item down to the newest. **Oldest first ⇅**, at the right of its heading, turns it around
(**Newest first ⇅**), and back; Later stays by due, the soonest first. This browser keeps the order, the same for every Desk.

Under its text an item has a short note, dim: why it is there or what is to be decided, so the list alone tells you what
it was about. The row shows two lines of it (all of it on hover, and in the sheet a long press opens); an item without
one, such as one added before notes, shows its text alone.

An item that belongs to a piece of work names its [topic](#topics) on a line under its note, by its color and its name
(`# todo-list`); with a mouse, pointing at it shows the topic's latest summary where the Desk's chat has it. A click
on it shows that topic alone in the chat, with its branches.

At the end of that line, else beside its worker, link and due, an item says when it was added, dim, as the chat's
messages have their time (`added 08:05`, `added yesterday 18:30`).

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
get follows the pointer, not the screen's width.

On a touch screen, **press and hold** an item (half a second, without moving) for a sheet from the bottom with all of its
actions, the menu's below. Cancel, or a tap above it, closes it. Moving a finger up or down over an item only scrolls the list, and moving it left [closes the drawer](#phone-swipes): neither does anything to the item.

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
  (closing the drawer of Desks on a phone; a chat filtered to a topic shows everything first). It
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
  a decision you owe; never a blocked worker or its own question in the answer panel (open or put off), which the Desk shows anyway. They
  also say what an **Add to to-do** adds, that each item gets a note and the topic of the work it belongs to, and that
  an item's worker is one that can carry it on, never one on a different subject.
- **Your `local.md`** can add to that.
- **You** tick items off on the Desk.

### To-do watch {#todo-watch}

- **Built in:** the **To-do watch** template a new schedule can start from, and `yoicks todo-status`, which its check
  runs: it wakes the Desk when a PR on its to-do list is merged, closed or no longer ready to merge, or an item's worker
  ended. Nothing watches GitHub until you add one.
- **You:** that schedule, on each Desk that should be watched, and its instruction, which says what the Desk does
  then, after a merge too ([Schedules: To-do watch](./schedules#todo-watch)).
- **After a merge:** a deploy is always your rule (that instruction, or the Desk's `local.md`), never Yoicks's.

## HTML pages {#pages}

For what reads badly as chat (a wide table, a chart, a mock-up), ask the Desk for a page, or it may offer one: a worker
makes an HTML file, and the Desk's post has its link, which opens in a tab of its own. It is a copy, as the file was
then, and lasts 30 days from its last update (older ones go when the next is made).

Ask for a change to a page and the Desk updates it: the same link, an old post's too, then shows the new version. Once
a page has two versions, a button at the bottom right says which one you see and its day (`v3 · 12/27`), and a tap on
it lists them all to open: **(old)**, in amber, is one that isn't the latest. The newest 10 stay, and go with their page.

To find one again, look beside the chat of the running Desk that made it: on a PC, **Pages** is under the [topics](#topics) in the pane
at the right; on a phone, it is the second tab, at the bottom, of the list that **Topics** or a [swipe](#phone-swipes) left opens. It has that Desk's own pages, the last
updated first, each with the time of that update, and a click opens one in a tab of its own (close it to come back). In the pane, topics and pages
take at most half the height each, unless the other needs less, and scroll apart. Drag the line between them to give one of them more
(or focus that line with Tab and press ↑ or ↓; a double click puts the halves back); this browser keeps it. While both fit, there is
nothing to share out and the line stays where it is.

With the pane folded (**⇥**), **Pages** on the strip opens it again with the latest page focused, so Enter opens that page. A number under it
says how many pages were made or updated since you last had the list in sight; on a phone, **Topics** counts them too, and the **Pages** tab
says **1 new**. They are the first ones of the list. Each browser counts for itself, and a Desk's pages from before it first showed them are not new.

**⋯** at the end of a page's line has its whole title, its version now, the day it is kept until and, under **Older versions**, each
earlier one (**v2**, **v1**) with its time: a click opens it in a tab of its own. The list is the same on a phone's tab, and
under **Start** on the screen of a stopped Desk that has pages.

**Ask the orchestrator** there, on a running Desk, quotes the page (with its id) in the composer, as for a [to-do](#todos), to ask about it;
a phone's list closes first, and while the Desk's question is open it is off. The Desk can't read the page itself: it asks the worker
that made it or, once that one is gone, has another read the page's copy (which may ask you to allow that file), and answers in the chat.

To delete a page you no longer need, choose **Delete…** in its **⋯**. For several, press **Select** at the top of the list,
tick them and press **Delete…** there (✕ or Escape stops selecting). Either way it asks first, with the title of each page
that would go (press one for a last look) and how many versions it has; **Delete** there deletes them for good, every
version. If one of them is updated meanwhile, it asks again. A phone's Back answers it no. A deleted page's link is a 404,
and the Desk can't update it. Only you can delete one; a Desk can't.

A page is one file of at most 10 MB, its images and videos in it (a video starts when you tap it): it loads nothing from
elsewhere. It can have JavaScript (to sort a table, switch between drafts, work out a sum), but not with a video or a sound
in the same page. That runs in Chrome 159 or later, over https or on localhost; other browsers show the page without it. In
such a page a link to another site shows its address first, and opens when you tap it there. A page opens only in a browser where you are
signed in to the app: elsewhere its link is a 404 ([what keeps it apart](../reference/security#pages)).

## On a phone and on a PC {#layout}

Opening the app lands on a Desk: the one used last (`#/desk/<name>`), else the first running, else the first
configured; an agent opened from a notification while the app was closed closes to that Desk. With none configured
there is still one Desk, named `default`, on the default Claude account: a first open of the app shows it, stopped,
with a line on what a Desk is and **Start**.

- **Its screen:** its chat with only the dialogue (tool calls hidden; while it works, a bubble at its end says what it
  is doing, with ■), beside the Desks and the Desk's column: what needs you there and its Claude account's agents
  (orchestrators aren't listed among them).
- **Its color**, so you can tell at a glance which Desk you are in: set one in its settings (Settings → **Desks**,
  **Color**: none, or one of eight), and every device shows it, with no restart. While the Desk is open the
  whole app takes it, as a browser takes a profile's color: the top bar and the rail (on a phone, the drawer of Desks and
  the browser's bar too) in a dark tone of it, the chat, the panels, the columns beside it and the composer in a tint of it. The text keeps its contrast,
  and the [topics](#topics)' colors stand out on it as before. Each Desk's square, on the rail and in a phone's top bar,
  is in its own color. With none, the app looks as it always has.
- **On a PC** a narrow rail at the far left lists the Desks: each a square with its name's first letter (its
  name under it), what waits on you there as a count on its corner and its status as a dot; a click opens the Desk,
  and **+** after the last adds one. At the rail's bottom is **⚙**, and over it, while the app has lost its connection to the bridge, an orange dot (on a phone, in the top bar). Beside the rail, under
  the Desk's name, its column: what needs you there (its question; its blocked agents, each with its question and
  **Answer…** on its row, see [Agents and panes](./app#menu); its to-do list), then its
  other agents (with their counts: working, done, idle), and last **Other**, the agents no Desk's account has, blocked
  first (a click on one opens its menu, **Open in herdr** first). The top bar, one row from the rail to the window's right edge,
  says what you are looking at: the Desk's name, its status, then, while
  it runs, its usage and model (cut short in a narrow window, the usage first), and **⋮** (and **Topics ▾** while its [topics](#topics) pane is folded); its status bar
  keeps only its warnings. Under it, at the right of a running Desk's chat, the pane of its [topics](#topics) and, under them, its [pages](#pages).
  Drag the edge between the Desk's column and the chat to make the column wider or narrower (or focus that edge with Tab
  and press ← or →); a double click puts its width back. This browser keeps the width, the same for every Desk.
  In the column, what needs you is over the agents. When the two don't both fit, each has half of the height and scrolls on its own, the
  heading of what it shows in sight; one that needs less leaves the rest to the other. Drag the line just over **Agents** to share the height otherwise (or focus
  it with Tab and press ↑ or ↓); a double click puts the halves back. This browser keeps that too, apart from the line between topics and pages.
  **Ctrl+1** to **Ctrl+9** open the first to the ninth Desk in the rail's order, from anywhere, typing in the composer
  too (not during an IME conversion). They work in a browser tab as well as in the installed app and in full screen,
  and never switch the browser's tabs: a number with no Desk, or one pressed while a dialog (Settings, a confirm) is
  open, does nothing.
- **On a phone** the top bar has the Desk's square at its left (on its corner, what waits on you at the other Desks),
  then its name and status, and at its right **Needs you · n**, what waits on you at this Desk (**To-do · n**, dim,
  while only items due later wait). Either opens a drawer from the left with a PC's two columns: the rail of Desks
  (**+** and **⚙** on it too) and the Desk's column, here in two tabs at its bottom, as topics and pages have. **To-do** is
  the to-do list, its number every item, those under Later too; **Agents** its agents, the blocked ones first, then Other's,
  with an orange number on the tab, which shows from the other one too, for those that wait on you. What the Desk itself asks
  you is a line over both. The drawer opens on **To-do**, but on **Agents** from **Needs you** while an agent of the Desk waits on you. A Desk picked
  on the rail shows under the drawer, which stays open on that Desk's column. A tap on an agent or a to-do item opens
  its menu there; **Open** shows the agent (closing it goes back to the drawer, on the same tab), **Ask the orchestrator** closes the
  drawer and quotes it in the composer. ✕, a tap on the dimmed chat, a swipe left, Escape and Back close the drawer. Under the top
  bar, the Desk's status bar has its usage and model and, while it runs, **⋮**, then its warnings. With two or more
  Desks, a row of them at the bottom, under the composer, opens one with a tap, each with its status dot and what waits
  on you there; it hides while the keyboard is up, and scrolls sideways when they don't fit.

### Swipes on a phone {#phone-swipes}

Over a Desk, a finger going **right** pulls that drawer out from the left, and one going **left** pulls the list of
[topics](#topics) and [pages](#pages) out from the right (while the Desk runs), so neither takes a reach to the top bar. The
drawer follows the finger: let go 80px on or more (about a fifth of the screen) and it opens, before that it goes back. The
swipe back closes it, as do the ✕ at its top right, a tap outside it, Escape and Back.

- A swipe does nothing when it starts within 32px of the screen's left or right edge, where the phone's own Back starts; on a
  text field, a question's answers, or a table or code that scrolls sideways; nor while the keyboard is up, text is selected or the page
  is zoomed.
- With the phone set to reduce motion, the drawer doesn't move along: it opens or closes as you let go.
