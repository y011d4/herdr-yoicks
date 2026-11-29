# Using the app

## Pane view gestures {#pane-view-gestures}


- **Pinch** zooms the terminal font (4–24px); **double-tap** returns to
  fit-to-width at the bottom. One finger pans.
- **Swipe down** scrolls into the pane's history — older output sits above the
  current screen, so dragging down reveals it (swipe up returns toward the
  latest output). For panes with terminal scrollback this is instant and local
  (the last 1000 lines are preloaded).
- Full-screen apps that keep no scrollback (e.g. Claude Code with
  `"tui": "fullscreen"`) scroll **their own** view instead: swipes are
  forwarded to the app as mouse-wheel events, with fling momentum. Expect a
  short delay per step — the app repaints remotely.
- While you read history, live updates pause; returning to the bottom (or
  double-tapping) resumes them.
- In a chat (a Claude pane's or a Home's), scrolling up from the newest message shows a
  **↓** at its bottom right, with a dot once new messages arrive; tapping it scrolls back to the
  newest message, and the chat follows new ones again.
- On a Home, a tap on a message (on a PC a right click, or the ↩ in its top-right corner) offers **Reply**: the
  composer shows a line of that message (✕ cancels it), and what you send starts with it as a quote, so
  the orchestrator knows what you answer. A reply shows that line on top of its bubble; tapping it
  scrolls to the message. The same menu has **Copy** (the whole message), the only item on a dim `[yoicks]` line.
  On a phone a long press selects words as anywhere else, to copy a part of a message.
- An orchestrator posts one message per topic: two workers' reports, or two questions that have nothing to do
  with each other, arrive as two messages even when it writes them in one turn, so a **Reply** quotes just the
  one you answer. (Its bundled rules have it write a line of `---` between the topics, a blank line before
  and after it, and the Home's chat shows each part as a message of its own, with its own Reply, Copy and
  time. A `---` written that way is therefore never a horizontal rule in a Home's chat; `***` still draws
  one inside a message.)
- **■** on a Home (shown while it works) interrupts the turn and brings the message you just sent back into the
  composer, with its reply line and images, so a slip of Enter or a typo is fixed and sent again. It is your last
  message, when no turn has ended since you sent it (so nothing comes back for a turn a `[yoicks]` line began, unless you wrote into it). A draft already in the
  composer stays: the message goes after it. In the chat the message it cut short says
  `interrupted` after its time, in the time's own small dim letters (`08:53 · interrupted`), and the last thing the
  orchestrator had said in reply to it `cut off`; their bubbles are a shade lighter, no more. Where no such message sits right over the cut (tools ran in between, or a `[yoicks]` line began the
  turn), a dim `interrupted` line marks the place. The orchestrator still has the first message in its session, and
  reads the second as its correction.
- A Home's chat shows when each message was sent (your local time; the day too when it isn't today). The
  time is the one Claude Code recorded in its transcript, so a reload or a restart keeps it.

Tip: Claude Code's `"tui": "fullscreen"` setting is what prevents scrollback
from accumulating. Remove it (default renderer) and restarted sessions build
terminal scrollback, giving you the smooth local scrolling path everywhere.

## Keybinding (optional) {#keybinding}


```toml
# ~/.config/herdr/config.toml
[[keys.command]]
key = "prefix+m"
type = "plugin_action"
command = "y011d4.yoicks.status"
description = "yoicks bridge status"
```
