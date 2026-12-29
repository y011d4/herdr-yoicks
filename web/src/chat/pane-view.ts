/**
 * pane-view.ts — the body of an opened pane (a pane route or a Desk), in its container:
 * the terminal (terminal.ts) and the chat view of a Claude pane's transcript. It owns that DOM
 * and everything that feeds it: the transcript availability probe (one at a time), its WS
 * messages (pane_output, transcript_items, the pane's agent_status), the 3s refresh / fallback
 * polling and the pane's part of visibilitychange. For a blocked pane in chat it reads the
 * prompt off the screen (opts.prompt: questions/PromptPanel.tsx draws it and sends the answers) and
 * closes its drawer once a tapped answer lands. chat/Pane.tsx draws the rest (its header, PaneHeader.tsx;
 * its composer, Composer.tsx; a Desk's status bar, DeskBar.tsx) and hears back through opts.
 * store.view.paneViewMode is the mode of the view on show (wsSendWatch reads it). One per opened pane (a
 * Desk under a drawer waits suspended, resumed as the drawer closes):
 * destroy() stops every timer and listener, and its late responses do nothing.
 * A headless orchestrator (hl:<name>) has no terminal: its view is the chat alone, empty until its
 * session's transcript has a line, and its question comes from the State (chat/Pane.tsx), not the screen.
 */

import { closeOverlay } from '../app/nav.ts';
import { orchestratorOfPane } from '../app/routes.ts';
import type { ParsedPrompt } from '../questions/prompt.ts';
import { answerOutcome, parsePrompt, promptIdentity, stripAnsi } from '../questions/prompt.ts';
import { ansiToHtml } from '../shared/ansi.ts';
import { apiGet, headlessName, orchestratorPost } from '../shared/api.ts';
import { away, showToast } from '../shared/notify.ts';
import { findPane, store } from '../shared/store.ts';
import { onWsMessage, wsSendWatch } from '../shared/ws.ts';
import type { ToolUse } from '../transcript/conversation.ts';
import { conversationItems, latestActivity } from '../transcript/conversation.ts';
import type { TimelineItem } from '../transcript.ts';
import type {
  HeadlessCompaction,
  HeadlessOutgoing,
  ReadResponse,
  TranscriptResponse,
  WsMessage,
  WsTranscriptItemsMessage,
} from '../types.ts';
import { createReader } from './read-line.ts';
import { createTerminal } from './terminal.ts';

const PANE_REFRESH_INTERVAL_MS = 3_000; // polling while pane detail is visible
const PROMPT_SCREEN_INTERVAL_MS = 1200;
const SETTLE_MS = 400; // a suggestion tapped this soon after the chat moved: the tap was for what was there before
const ANSWER_CONFIRM_MS = 10_000; // still on the same prompt this long after the press → say so

interface PaneViewOpts {
  /** the terminal ⇄ chat toggle: shown once the pane has a transcript */
  showToggle(visible: boolean): void;
  /** store.view.paneViewMode was set (the toggle's label; Desk's terminal keys) */
  modeChanged(): void;
  /** the answer panel's content while the pane is blocked in chat; null: no panel */
  prompt(p: PanelPrompt | null): void;
  /** the chat's ↓: `away`, the user left its newest item (it no longer follows); `unread`, items came
   *  meanwhile. Told only when either changes. */
  jump(away: boolean, unread: boolean): void;
  /** a Desk's posts unread, once the first is over what shows; 0: none, or it is in sight. Told only when it changes. */
  above?(n: number): void;
  /** a Desk's Reply on one of its messages: that message's quote line, for the composer (a suggestion's pencil: its words too) */
  reply?(quote: string, text?: string): void;
  /** a Desk's Add to to-do on one of its orchestrator's messages: that message's Add to to-do line, to send */
  todo?(line: string): void;
  /** a Desk's suggestion tapped under its post: the reply to send. False: it didn't go */
  answer?(text: string): Promise<boolean>;
  /** a Desk's ■, on its typing bubble: interrupts its turn; a waiting post's Take back: takes back that `message` alone */
  interrupt?(message?: string): void;
  /** a Desk's Clear, through its confirmation: offered under a reply the model's safeguards stopped */
  clear?(): void;
  /** draws the chat's items into its element: chat/ChatLog.tsx's createChatLog, passed in so this module imports no UI */
  chatLog(el: HTMLElement, opts: ChatLogOpts): ChatLog;
}

/** The chat's items as drawn, in the element they were given (chat/ChatLog.tsx). This view keeps the element and the scroll. */
export interface ChatLog {
  /** draws `items` in place of the log (none: "No messages yet.") */
  reset(items: TimelineItem[]): void;
  /** adds `items` at the end */
  append(items: TimelineItem[]): void;
  /** draws a Desk's outbox (its State's headless.outbox) after the items: each entry until the log has had an item with
   *  its id (drawn, or told by taken), across resets */
  outbox(entries: HeadlessOutgoing[]): void;
  /** what a Desk's compactions did to its context (its State's headless.compactions): its dividers say it */
  compactions(list: HeadlessCompaction[]): void;
  /** the transcript's items, the ones a Desk's chat hides too (a local command's line): their ids are had */
  taken(items: TimelineItem[]): void;
  /** a Desk's: its orchestrator at work, after everything else (Typing): what it is doing; null: none */
  typing(label: string | null): void;
  /** a Desk's: the line of how far the user has read, over the post with that key (read-line.ts); null: none */
  line(key: string | null): void;
  destroy(): void;
}

/** `desk`: an orchestrator's Desk, where its replies are bubbles too (the left ones); `reply`: its messages'
 *  Reply, which gets the message's quote line (transcript/quotes.ts's quoteLine); `todo`: an orchestrator message's Add to to-do,
 *  which gets its Add to to-do line; `answer`: a suggestion's tap, which gets the reply to send; `undelivered`: an undelivered outbox entry's Resend (resend) and Dismiss;
 *  `interrupt`: the typing bubble's ■, a waiting entry's Take back (its id); `clear`: the Desk's Clear, under a stopped reply; `deskName`: the Desk's name, whose chat this is: its items are that Desk's chat on
 *  show (store.ts's setDeskChat), by topic. */
export interface ChatLogOpts {
  desk?: boolean;
  reply?: PaneViewOpts['reply'];
  todo?: (line: string) => void;
  answer?: PaneViewOpts['answer'];
  undelivered?: (id: string, resend: boolean) => void;
  interrupt?: (message?: string) => void;
  clear?: () => void;
  deskName?: string;
}

/** What the answer panel (questions/PromptPanel.tsx) shows. */
export interface PanelPrompt {
  /** the menu read off the screen (null: none); kept while its identity holds */
  parsed: ParsedPrompt | null;
  /** its identity ('' without a menu): an answer's expect_prompt */
  id: string;
  /** the live screen as HTML (ansiToHtml); null before the first read */
  screen: string | null;
}

export interface PaneView {
  /** the toggle: chat or terminal; persist = remember it as the pane's view (for the app's life) */
  setMode(mode: 'terminal' | 'chat', persist: boolean): void;
  /** under a drawer (a Desk's): it stops (no timers, no messages, no reads) and keeps its DOM as it is */
  suspend(): void;
  /** back on show: it goes on where it was (its mode, its chat and scroll), the shell re-sends its watch */
  resume(): void;
  /** a new State: the answer panel follows the pane's status */
  onState(): void;
  /** after input: re-read the terminal at once (terminal.ts echo; a Desk has none) */
  echo(): void;
  /** a tapped answer to the prompt `id` is sent (`post`): once it lands and the agent resumes
   *  work, close the drawer (not on a Desk, nor for "Chat about this": `chat`) */
  answered(id: string, chat: boolean, post: Promise<unknown>): void;
  /** after a 409: read the prompt on screen now and show it, unless `current()` turned false */
  reread(current: () => boolean): Promise<void>;
  /** the ↓: the chat scrolls to its newest item (smoothly, unless the user asks for reduced motion) and
   *  follows new ones again */
  toBottom(): void;
  /** the ↑ n new: the chat goes to the line where the user read up to; `read`, its ✕: all of it is read instead */
  toLine(read?: boolean): void;
  destroy(): void;
}

const LINE_FROM_TOP = 96; // a chat that goes to its line keeps this much of what was read over it
const NEAR_BOTTOM_PX = 60; // a chat scrolled this close to its end is on its newest item: it follows again, no ↓

// The view a pane was switched to here, for the app's life (not stored): a pane opens on its chat, but for
// one whose terminal was chosen.
const chosenView = new Map<string, 'terminal' | 'chat'>();
const preferredView = (paneId: string): 'terminal' | 'chat' => chosenView.get(paneId) ?? 'chat';

// Whether the state currently reports this pane as running Claude — the only
// kind that can ever have a transcript, so the only kind worth re-probing.
function paneIsClaude(paneId: string): boolean {
  const agent = findPane(paneId)?.pane?.agent;
  return (agent?.name ?? agent?.displayName ?? '').toLowerCase().includes('claude');
}

// A tapped answer until it is seen landing (settlePendingAnswer). `back`: close the drawer once
// the agent resumes work (false = stay); `prompt`: the identity of the prompt it answers.
interface PendingAnswer {
  prompt: string;
  back: boolean;
  sent: boolean;
  resumed: boolean;
  timer: ReturnType<typeof setTimeout> | null;
}

/** The view a pane opens on: a headless orchestrator's chat; a Claude pane's chat, but where its terminal was
 *  chosen (an orchestrator's always its chat); any other pane's terminal. Also the route's first watch (app/routing.tsx). */
export function openingMode(paneId: string): 'terminal' | 'chat' {
  if (paneId.startsWith('hl:')) return 'chat';
  return paneIsClaude(paneId) && (preferredView(paneId) === 'chat' || orchestratorOfPane(store.appState, paneId))
    ? 'chat'
    : 'terminal';
}

/** Desk `desk`'s undelivered message's Resend (`resend`) and Dismiss (its chat's): the State shows what came of it. */
const undelivered =
  (desk: string) =>
  (id: string, resend: boolean): void => {
    orchestratorPost(desk, 'undelivered', resend ? { id, resend } : { id, dismiss: true }).catch((err: Error) =>
      showToast(resend ? 'Not resent' : 'Not dismissed', err.message),
    );
  };

export function createPaneView(container: HTMLElement, paneId: string, opts: PaneViewOpts): PaneView {
  const { view } = store;
  const headless = paneId.startsWith('hl:');
  const terminalEl = Object.assign(document.createElement('div'), {
    className: 'terminal-output',
    id: 'terminal-output',
  });
  const chatEl = Object.assign(document.createElement('div'), { className: 'chat-log', id: 'chat-log' });
  chatEl.style.display = 'none';
  container.replaceChildren(terminalEl, chatEl);
  const term = createTerminal(terminalEl, { paneId });
  const listeners = new AbortController();
  const { signal } = listeners;
  let destroyed = false;
  // A tap on a link while text in the log is selected only ends the selection: on a phone
  // that tap is how a selection is dismissed, so it mustn't open a tab. (A long press on a
  // link keeps the browser's own menu: open, copy the link.)
  chatEl.addEventListener(
    'click',
    (e) => {
      const sel = getSelection();
      if (!sel || sel.isCollapsed || !chatEl.contains(sel.anchorNode) || !(e.target as Element).closest('a')) return;
      e.preventDefault();
      sel.removeAllRanges();
    },
    { signal },
  );

  // `pinned`: the chat stays at its newest item: an append follows, and so does the log growing under it (an
  // image coming in after its item was drawn) or its box shrinking (the composer growing, the phone's keyboard).
  // The user unpins it, scrolling up (a scroll down to the end, or the ↓, pins it again) or opening a tool
  // result that runs past the end; not the log growing, which a scroll position alone can't tell from it.
  // The ↓ (opts.jump) shows while it is unpinned, with a dot once items came meanwhile.
  let pinned = true;
  let unread = false;
  let newest = ''; // the newest item on show (JSON): a reset keeping the reader's place has news when its own differs
  let lastTop = 0;
  let told = { away: false, unread: false };
  let above = 0;
  const fromBottom = (): number => chatEl.scrollHeight - chatEl.scrollTop - chatEl.clientHeight;
  function reportJump(): void {
    const n = reader?.above() ?? 0;
    if (n !== above) opts.above?.(n);
    above = n;
    const away = mode === 'chat' && !pinned;
    if (!away) unread = false;
    if (away === told.away && unread === told.unread) return;
    told = { away, unread };
    opts.jump(away, unread);
  }
  let moved = -SETTLE_MS; // when what is on show last moved: the chat went to its end, or items came (and others' buttons went)
  const toEnd = (): void => {
    pinned = true;
    held = false;
    const was = chatEl.scrollTop;
    chatEl.scrollTop = chatEl.scrollHeight;
    if (chatEl.scrollTop !== was) moved = performance.now();
  };
  // to the line where the user read up to; at the chat's end where that shows it, or there is none
  const toLine = (): void => {
    toEnd();
    const line = chatEl.querySelector('[data-read-line]')?.getBoundingClientRect().top;
    const over = line === undefined ? 0 : chatEl.getBoundingClientRect().top + LINE_FROM_TOP - line;
    if (over <= 0) return;
    moved = performance.now();
    chatEl.scrollTop -= over;
    lastTop = chatEl.scrollTop;
    pinned = fromBottom() < NEAR_BOTTOM_PX; // all of a short chat is on show
    reader!.release(); // from there on it is read
  };
  // a pinned chat has more: to its end; to its line (`start`: the user finds it there) unless posts were unread over it already
  const follow = (start: boolean): void => {
    if (start && !above) toLine();
    else {
      toEnd();
      reader?.hold('came', true);
    }
  };
  // `held`: a card opened in the chat to be answered there (questions/QuestionCard.tsx's `unpin` event) unpinned it, and the chat
  // reaching its end doesn't pin it again (opening may scroll it there, a short chat): what comes in meanwhile would carry the
  // card away. The user's own scroll (a finger moving, a wheel), a message sent or the ↓ ends it.
  let held = false;
  chatEl.addEventListener(
    'unpin',
    () => {
      pinned = false;
      held = true;
      reportJump();
    },
    { signal, capture: true },
  );
  let down: Touch | undefined;
  chatEl.addEventListener('touchstart', (e) => (down = e.touches[0]), { signal, passive: true });
  for (const user of ['touchmove', 'wheel'] as const)
    chatEl.addEventListener(
      user,
      (e) => {
        const t = (e as TouchEvent).touches?.[0];
        // across is no scroll of it: a phone's drawer pulled out (shared/SideDrawer.tsx)
        if (t && down && Math.abs(t.clientX - down.clientX) > Math.abs(t.clientY - down.clientY)) return;
        held = false;
        reader?.release();
      },
      { signal, passive: true },
    );
  chatEl.addEventListener(
    'scroll',
    () => {
      if (fromBottom() < NEAR_BOTTOM_PX) pinned ||= !held;
      else if (chatEl.scrollTop !== lastTop) {
        if (chatEl.scrollTop < lastTop) pinned = false;
        reader?.release(); // by a key or the scrollbar too
      }
      lastTop = chatEl.scrollTop;
      reportJump();
    },
    { signal, passive: true },
  );
  chatEl.addEventListener(
    'toggle',
    () => {
      // a <details>: the user's own change to the log, which moves what is under it
      moved = performance.now();
      pinned = !held && fromBottom() < NEAR_BOTTOM_PX;
      reportJump();
    },
    { signal, capture: true },
  );
  const stay = (): void => {
    if (mode === 'chat' && pinned) toEnd();
  };
  chatEl.addEventListener('load', stay, { signal, capture: true });
  // filtered otherwise, or its older posts come (ChatLog.tsx, which takes it to its end itself)
  chatEl.addEventListener(
    'moved',
    () => {
      moved = performance.now();
      // other posts on show, at their end (not during React's render)
      queueMicrotask(() => {
        reader?.place();
        reader?.hold('shown', true);
      });
    },
    { signal },
  );
  const resized = new ResizeObserver(stay);
  resized.observe(chatEl);
  signal.addEventListener('abort', () => resized.disconnect());

  // ── Chat view (Claude Code transcript) ──────────────────────────────────────
  // Availability is probed per pane; the terminal stays the fallback. The opening mode (openingMode)
  // is set at the end of this function.
  view.paneViewMode = 'terminal';
  let mode: 'terminal' | 'chat' = 'terminal'; // this view's (view.paneViewMode is the one on show's)
  let suspended = false; // under a drawer (suspend/resume)
  let epoch = 0; // bumped by each suspend: a response to a request from before it never applies
  let wanted: { mode: 'terminal' | 'chat'; persist: boolean } | null = null; // a setMode while suspended, for the resume
  const desk = view.deskMode; // a Desk's view (the global changes under a drawer)
  // draws the items (React) into chatEl; this keeps the scroll. A Desk's are its chat on show, by topic too
  const chat = opts.chatLog(chatEl, {
    desk,
    reply: desk ? opts.reply : undefined,
    todo: desk ? opts.todo : undefined,
    answer: desk
      ? async (text) => {
          if (performance.now() - moved < SETTLE_MS || !opts.answer) return false;
          answers.add(text);
          return opts.answer(text);
        }
      : undefined,
    undelivered: headless ? undelivered(headlessName(paneId)!) : undefined,
    interrupt: headless ? opts.interrupt : undefined,
    clear: headless ? opts.clear : undefined,
    deskName: desk ? (headlessName(paneId) ?? undefined) : undefined,
  });
  // a Desk's: how far the user has read it
  const reader =
    desk && headless
      ? createReader(chatEl, headlessName(paneId)!, (line, go) => {
          chat.line(line);
          if (go) toLine();
          reportJump();
        })
      : null;
  // A Desk's messages its transcript doesn't show yet (its State's headless.outbox), drawn after the chat's items: one
  // just sent brings the chat to its end, as the user is looking for it there; but not a suggestion's tap (`answers`),
  // which leaves it where it is read, the next post to answer in reach
  const answers = new Set<string>();
  let outbox: string[] = [];
  function showOutbox(): void {
    const list = headless ? (orchestratorOfPane(store.appState, paneId)?.headless.outbox ?? []) : [];
    const ids = list.map((o) => `${o.id} ${o.state}`);
    if (ids.join() === outbox.join()) return;
    const sent = list.filter((o) => !outbox.some((was) => was.startsWith(`${o.id} `)));
    const added = sent.some((o) => !answers.has(o.text));
    outbox = ids;
    chat.outbox(list);
    const from = pinned;
    if (added || pinned) toEnd();
    if (sent.length) reader?.hold('send', added && !from);
    reportJump();
  }
  showOutbox();
  // what its compactions did to its context (its State's headless.compactions): the chat's dividers say it, a figure that
  // comes after its line (Claude Code is asked once the boundary is written) too
  let compactions = '[]';
  // its question answered: what the panel covered is in sight, read no more than after a send
  let asked = false;
  function showAnswered(): void {
    const asks = !!(headless && orchestratorOfPane(store.appState, paneId)?.headless.pending);
    if (asked && !asks) reader?.hold('send', false);
    asked = asks;
  }
  showAnswered();
  function showCompactions(): void {
    const list = headless ? (orchestratorOfPane(store.appState, paneId)?.headless.compactions ?? []) : [];
    const key = JSON.stringify(list);
    if (key === compactions) return;
    compactions = key;
    chat.compactions(list);
    stay();
  }
  showCompactions();
  let historyLoaded = false; // the terminal's scrollback is in (read with a look at the terminal until it is)
  let chatAvailable = false;
  let chatSessionId: string | null = null;
  let chatCursor = 0; // byte offset into the transcript for incremental fetches
  let chatProbing = false; // an availability probe is in flight — prevents overlap
  let activity: string | null = null; // Desk: latest tool call since the orchestrator last spoke
  // A Desk's orchestrator at work: a bubble at the chat's end (chat/ChatLog.tsx's Typing) while its State says so (working:
  // from the message that starts a turn to its end, an interrupt, a Stop or its child's end; a State read after a
  // reconnect says it anew), with what it is doing: "compacting…", its latest tool call, else "thinking…"; and its ■.
  let typing: string | null = null;
  function showTyping(): void {
    const h = headless ? orchestratorOfPane(store.appState, paneId)?.headless : undefined;
    const next =
      h?.status !== 'working' ? null : h.compact?.state === 'running' ? 'compacting…' : (activity ?? 'thinking…');
    if (next === typing) return;
    typing = next;
    chat.typing(next);
    stay();
  }
  showTyping();
  let calls = new Map<string, ToolUse>(); // Desk: its questions' and yoicks tool calls, by tool_use id, so their results show (conversationItems)

  // Pending-prompt panel: when a claude pane is blocked (waiting for input), the
  // chat surfaces an answer UI — tappable options for a pending AskUserQuestion,
  // or the live terminal screen for any other prompt (permission, plan, y/n).
  let prompt: PanelPrompt | null = null; // the panel's content (null: no panel)
  let promptScreenTimer: ReturnType<typeof setInterval> | null = null;
  let promptPollSeq = 0; // monotonic request id; bumped on stop to invalidate an in-flight poll
  let promptPollActive = 0; // reqId of the poll currently in flight (0 = none) — prevents overlap
  let pendingAnswer: PendingAnswer | null = null;
  let paneRefreshTimer: ReturnType<typeof setInterval> | null = null;

  // One GET decides availability, reveals the toggle, and (when chat is preferred)
  // switches straight in using the payload it just fetched — no second request.
  async function initChatAvailability(): Promise<void> {
    if (chatProbing) return; // one probe in flight — don't overlap (so a slow probe still applies)
    chatProbing = true;
    const reqEpoch = epoch;
    try {
      const data = await apiGet<TranscriptResponse>(`/api/panes/${encodeURIComponent(paneId)}/transcript`);
      if (destroyed || suspended || reqEpoch !== epoch) return;
      chatAvailable = data.available;
      opts.showToggle(chatAvailable);
      // the orchestrator is someone to talk to: always open it as chat
      if (chatAvailable && (preferredView(paneId) === 'chat' || orchestratorOfPane(store.appState, paneId)))
        switchToChat(data, false);
      else opts.modeChanged(); // staying on the terminal: Pane.tsx shows its keys
    } catch {
      // leave the terminal view; toggle stays hidden (Pane.tsx shows the keys)
      if (!destroyed && !suspended && reqEpoch === epoch) opts.modeChanged();
    } finally {
      chatProbing = false;
    }
  }

  // persist=true only for an explicit user toggle; automatic switches (honoring an
  // existing preference, or falling back on a transient transcript miss) must not
  // rewrite the stored preference.
  function switchToChat(initial?: TranscriptResponse, persist = true): void {
    if (!chatAvailable || destroyed || suspended) return;
    view.paneViewMode = mode = 'chat';
    if (persist) chosenView.set(paneId, 'chat');
    terminalEl.style.setProperty('display', 'none');
    chatEl.style.setProperty('display', '');
    opts.modeChanged();
    if (initial?.items) {
      chatSessionId = initial.sessionId ?? null;
      chatCursor = initial.cursor ?? 0;
      renderChatReset(initial.items);
    } else {
      void loadChatInitial();
    }
    wsSendWatch(); // server: stop pane watch, start transcript watch
    updatePromptPanel(); // reveal the answer panel if the pane is already blocked
  }

  function switchToTerminal(persist = true): void {
    if (destroyed || suspended) return;
    view.paneViewMode = mode = 'terminal';
    if (persist) chosenView.set(paneId, 'terminal');
    chatEl.style.setProperty('display', 'none');
    terminalEl.style.setProperty('display', '');
    reportJump(); // no ↓ over the terminal
    opts.modeChanged();
    updatePromptPanel(); // hide the answer panel (chat-only)
    wsSendWatch(); // server: stop transcript watch, resume pane watch
    lookAtTerminal(); // repaint the live screen the user returns to
  }

  // The terminal's live screen, read again, and its scrollback with its first look (a pane opened on its chat,
  // or one suspended before its first read was done).
  function lookAtTerminal(): void {
    const lookEpoch = epoch; // one from before a suspend leaves the scrollback to the resume's look
    void term.refresh().then(() => {
      if (destroyed || suspended || lookEpoch !== epoch || historyLoaded) return;
      void term.loadHistory().then((ok) => {
        if (ok) historyLoaded = true;
      });
    });
  }

  async function loadChatInitial(): Promise<void> {
    // switchToChat starts the WS transcript watch alongside this request; if that
    // watch (or anything else) advances the chat state while this GET is in flight,
    // its result is stale — capture the start state and drop a mismatched reply so
    // the slower initial load can't replace a fresher log or rewind the cursor.
    const reqSession = chatSessionId;
    const reqCursor = chatCursor;
    const reqEpoch = epoch;
    try {
      const data = await apiGet<TranscriptResponse>(`/api/panes/${encodeURIComponent(paneId)}/transcript`);
      if (destroyed || suspended || reqEpoch !== epoch || mode !== 'chat') return;
      if (chatSessionId !== reqSession || chatCursor !== reqCursor) return; // superseded in flight
      if (!data.available) {
        noTranscript();
        return;
      }
      opts.showToggle(!headless); // opened on its chat: the toggle once a transcript is there (the socket may be down)
      chatSessionId = data.sessionId ?? null;
      chatCursor = data.cursor ?? 0;
      renderChatReset(data.items ?? []);
    } catch {
      // keep whatever is shown; the WS watch will refresh
    }
  }

  function renderChatReset(items: TimelineItem[], preserveScroll = false): void {
    // A reconnect re-watch resends the same session's tail; keep the user where
    // they were reading instead of snapping to the bottom.
    const prevTop = chatEl.scrollTop;
    chat.taken(items); // the outbox's messages it has, a hidden line's too
    if (desk) {
      activity = latestActivity(items, null);
      showTyping();
      calls = new Map();
      items = conversationItems(items, calls);
    }
    chat.reset(items);
    const last = JSON.stringify(items.at(-1) ?? null);
    const keep = preserveScroll && !pinned;
    if (preserveScroll) chatEl.scrollTop = prevTop;
    reader?.items(!keep);
    if (keep) {
      // items came meanwhile (its cursor also moves over lines never drawn). A reset is a capped tail: what it shows
      // is newer than an item on show that fell out of it, but a Desk's may show nothing (its hidden tools filled it)
      if (items.length && last !== newest) unread = true;
    } else if (preserveScroll) follow(true);
    else toLine();
    newest = last;
    reportJump();
  }

  function appendChatItems(items: TimelineItem[]): void {
    if (items.length === 0) return;
    chat.taken(items);
    if (desk) {
      activity = latestActivity(items, activity);
      showTyping();
      items = conversationItems(items, calls);
      if (items.length === 0) return;
    }
    // follow the end only while pinned there — don't yank the user out of history they've scrolled up to read
    chat.append(items);
    reader?.items(false);
    newest = JSON.stringify(items.at(-1));
    moved = performance.now();
    if (pinned) follow(away());
    if (!pinned) unread = true;
    reportJump();
  }

  // No transcript: a pane falls back to its terminal. A headless orchestrator has none: its chat
  // shows empty until its session's first line (a start or a Clear writes none before the first message).
  function noTranscript(): void {
    if (headless) {
      if (chatSessionId !== null || !chatEl.hasChildNodes()) {
        chatSessionId = null;
        chatCursor = 0;
        renderChatReset([]);
      }
      return;
    }
    chatAvailable = false;
    opts.showToggle(false);
    if (mode === 'chat') switchToTerminal(false);
  }

  function onTranscriptItems(msg: WsTranscriptItemsMessage): void {
    if (!msg.available) {
      noTranscript();
      return;
    }
    chatAvailable = true;
    opts.showToggle(!headless); // a headless orchestrator has no terminal to toggle to
    if (mode !== 'chat') return; // availability noted; content applies only in chat mode
    // a re-watch (a reconnect, a resume) resending what is on show: nothing to redraw
    // ponytail: one that moved on comes back as a same-session reset (one redraw, scroll kept); appending
    // from the cursor instead needs watch_transcript to take one
    if (msg.reset && msg.sessionId != null && msg.sessionId === chatSessionId && msg.cursor === chatCursor) return;
    if (msg.reset || msg.sessionId !== chatSessionId) {
      // Same session (a reconnect re-watch) → keep scroll; a new session → bottom.
      const sameSession = msg.sessionId != null && msg.sessionId === chatSessionId;
      chatSessionId = msg.sessionId ?? null;
      chatCursor = msg.cursor;
      renderChatReset(msg.items, sameSession);
    } else {
      chatCursor = msg.cursor;
      appendChatItems(msg.items);
    }
  }

  // HTTP fallback while the WS is down: fetch items past the cursor for the same
  // session (mirrors the transcript watch).
  async function pollChatFallback(): Promise<void> {
    if (destroyed || suspended || mode !== 'chat') return;
    const reqEpoch = epoch;
    // The response is only valid against the state this request started from. If
    // anything (a WS reset/push, or a newer poll) advances the session or cursor
    // while the request is in flight, applying it — append OR reset — would
    // duplicate or rewind, so capture the start state and drop a mismatched reply.
    const reqCursor = chatCursor;
    const reqSession = chatSessionId;
    const q = chatSessionId ? `?session=${encodeURIComponent(chatSessionId)}&after=${reqCursor}` : '';
    try {
      const data = await apiGet<TranscriptResponse>(`/api/panes/${encodeURIComponent(paneId)}/transcript${q}`);
      if (destroyed || suspended || reqEpoch !== epoch || mode !== 'chat') return;
      // Drop any response whose request start no longer matches the current state
      // BEFORE acting on it — a stale available:false must not force the terminal
      // after a WS push/reset already advanced the chat.
      if (chatSessionId !== reqSession || chatCursor !== reqCursor) return; // superseded in flight
      if (!data.available) {
        noTranscript();
        return;
      }
      chatAvailable = true;
      opts.showToggle(!headless); // opened on its chat with the socket down: the toggle once a transcript is there
      if (data.reset || data.sessionId !== chatSessionId) {
        chatSessionId = data.sessionId ?? null;
        chatCursor = data.cursor ?? 0;
        renderChatReset(data.items ?? []);
      } else {
        const next = data.cursor ?? chatCursor;
        if (next <= chatCursor) return; // no new items past what we've shown
        chatCursor = next;
        appendChatItems(data.items ?? []);
      }
    } catch {
      // transient; retry next tick
    }
  }

  // ── Pending-prompt panel (answer UI when the pane is blocked) ────────────────

  function showPrompt(p: PanelPrompt | null): void {
    prompt = p;
    opts.prompt(p);
  }

  function updatePromptPanel(): void {
    const status = findPane(paneId)?.pane?.agent?.status;
    const blocked = !headless && mode === 'chat' && status === 'blocked';
    if (!blocked) {
      // Pane is no longer waiting: the answer (if one was just sent) has landed. The
      // panel goes, and with it the post-send cooldown that was suppressing re-taps.
      if (prompt) showPrompt(null);
      stopPromptScreenPoll();
      return;
    }
    // A fresh blocked episode (panel was hidden, now shown): a distinct prompt, on a
    // new panel with no cooldown left from a prior answer.
    if (!prompt) showPrompt({ parsed: null, id: '', screen: null });
    startPromptScreenPoll();
  }

  // The prompt on screen: a new one only when its identity changes, so a poll tick
  // can't wipe a button the instant the user taps it, and a genuinely new prompt (even
  // one with the same parsed signature) does get fresh buttons. `sid` is the identity
  // of the screen `parsed` came from; `screen`, that screen (HTML).
  function renderPromptPanel(parsed: ParsedPrompt | null, sid: string, screen = prompt?.screen ?? null): void {
    if (!prompt) return; // the panel went meanwhile
    if (sid === prompt.id) {
      // same prompt still on screen — same buttons (keeps a tap from being wiped)
      if (screen !== prompt.screen) showPrompt({ ...prompt, screen });
      return;
    }
    // The answer moved the agent on to another prompt (the next question, the Submit tab
    // of several): it landed, and the user stays for that one.
    if (parsed && pendingAnswer && sid !== pendingAnswer.prompt) dropPendingAnswer();
    showPrompt({ parsed, id: sid, screen });
  }

  function startPromptScreenPoll(): void {
    if (promptScreenTimer) return;
    const tick = async (): Promise<void> => {
      if (promptPollActive) return; // a poll is in flight — don't overlap (so slow reads aren't all discarded)
      if (mode !== 'chat' || destroyed) {
        stopPromptScreenPoll();
        return;
      }
      if (document.hidden) return; // a full screen read every 1.2s — skip while nobody can see it
      if (findPane(paneId)?.pane?.agent?.status !== 'blocked') {
        updatePromptPanel();
        return;
      }
      const reqId = ++promptPollSeq;
      promptPollActive = reqId;
      try {
        const data = await apiGet<ReadResponse>(
          `/api/panes/${encodeURIComponent(paneId)}/read?source=visible&format=ansi`,
        );
        // stopPromptScreenPoll bumps promptPollSeq to invalidate a poll from a prior
        // session; the in-flight guard means no concurrent tick supersedes this one.
        if (reqId !== promptPollSeq || destroyed || mode !== 'chat') return;
        const ansi = data.ansi ?? data.text ?? '';
        const stripped = stripAnsi(ansi);
        const parsed = parsePrompt(stripped);
        renderPromptPanel(parsed, parsed ? promptIdentity(stripped) : '', ansiToHtml(ansi));
      } catch {
        /* transient — keep the last screen */
      } finally {
        if (promptPollActive === reqId) promptPollActive = 0; // only our own poll clears the guard
      }
    };
    void tick();
    promptScreenTimer = setInterval(() => {
      void tick();
    }, PROMPT_SCREEN_INTERVAL_MS);
  }

  function stopPromptScreenPoll(): void {
    if (promptScreenTimer) {
      clearInterval(promptScreenTimer);
      promptScreenTimer = null;
    }
    promptPollSeq++; // invalidate any in-flight poll so its late response can't render
    promptPollActive = 0; // let a fresh poll start after re-entering (the old one won't clear this)
  }

  // Read the live prompt off the screen: its parsed form and its region identity
  // (null if the read fails). `id` is '' when no prompt/menu is present.
  async function readPromptScreen(): Promise<{ parsed: ParsedPrompt | null; id: string } | null> {
    try {
      const d = await apiGet<ReadResponse>(`/api/panes/${encodeURIComponent(paneId)}/read?source=visible&format=ansi`);
      const stripped = stripAnsi(d.ansi ?? d.text ?? '');
      const parsed = parsePrompt(stripped);
      return { parsed, id: parsed ? promptIdentity(stripped) : '' };
    } catch {
      return null;
    }
  }

  function dropPendingAnswer(): void {
    if (pendingAnswer?.timer) clearTimeout(pendingAnswer.timer);
    pendingAnswer = null;
  }

  // After a tapped answer: the pane going `working` shows it reached the agent and the
  // agent moved on, so its drawer closes, back to the screen it was opened from
  // (answerOutcome). Several questions only get there after the Submit tab: each earlier
  // answer leaves the pane blocked on the next prompt (renderPromptPanel drops the
  // pending answer). A permission prompt is treated the same: Yes resumes work, while No
  // leaves the agent waiting for the user's instructions (blocked → done, no `working`,
  // seen live), so the user stays to type them.
  function settlePendingAnswer(): void {
    const a = pendingAnswer;
    if (!a) return;
    const status = findPane(paneId)?.pane?.agent?.status;
    if (status === 'working') a.resumed = true; // may come before the press is confirmed
    const outcome = answerOutcome(a.sent, a.resumed, status);
    if (outcome === 'wait') return;
    dropPendingAnswer();
    if (outcome === 'back' && a.back) closeOverlay();
  }

  // ── Server messages, polling, visibility ────────────────────────────────────

  const unsubscribe = onWsMessage((msg: WsMessage) => {
    if (suspended) return; // its watch is the drawer's now: what comes is late
    if (msg.type === 'pane_output' && msg.paneId === paneId) {
      term.setAppScroll(msg.appScroll); // server decides from fresh scroll metadata
      term.render(msg.ansi);
    } else if (msg.type === 'transcript_items' && msg.paneId === paneId) {
      onTranscriptItems(msg);
    } else if (msg.type === 'agent_status' && msg.paneId === paneId) {
      // A tapped answer's pane going `working`: these events come one by one, while state
      // snapshots are debounced and can skip a short `working` (blocked → done).
      if (msg.to === 'working' && pendingAnswer) {
        pendingAnswer.resumed = true;
        settlePendingAnswer();
      }
      // Refresh the screen (not while hidden — visibilitychange re-reads it on return)
      if ((msg.to === 'blocked' || msg.to === 'done') && !document.hidden && !headless) void term.refresh();
    }
  });

  function startPaneRefresh(): void {
    if (paneRefreshTimer) return; // one at a time
    paneRefreshTimer = setInterval(() => {
      if (document.hidden) return;
      // A claude pane's transcript may appear shortly after the pane opens (session
      // just started, JSONL not written yet). Re-probe until chat is found so the
      // view upgrades without a manual reload; non-claude panes are never probed.
      if (!chatAvailable && mode === 'terminal' && paneIsClaude(paneId)) {
        void initChatAvailability();
      }
      // While the WS watch is pushing, client polling is redundant — poll only as
      // a fallback when the socket is down, for whichever view is active.
      if (!store.wsConnected) {
        if (mode === 'chat') void pollChatFallback();
        else void term.refresh();
      }
    }, PANE_REFRESH_INTERVAL_MS);
  }

  // Back on screen: re-read what's shown. In chat mode the transcript watch keeps
  // pushing while the WS is up, so the HTTP fallback must only run when the socket is
  // down — otherwise a fallback response racing a WS push duplicates items and rewinds
  // chatCursor. (The shell's own listener resumes the watch and clears notifications.)
  document.addEventListener(
    'visibilitychange',
    () => {
      if (document.hidden && reader) {
        reader.sync();
        reader.place(); // left: the next look starts at the line
        if (pinned) toLine();
      }
      if (document.hidden || suspended) return;
      if (mode === 'chat') {
        if (!store.wsConnected) void pollChatFallback();
      } else void term.refresh();
    },
    { signal },
  );

  // Current screen first (small, fast), then the scrollback above it; then polling, and the probe for a
  // Claude transcript (it reveals the toggle and switches to chat when that's the preferred view).
  if (openingMode(paneId) === 'chat') {
    // straight to the chat: a headless orchestrator has no terminal; a Claude pane opens on its chat, not
    // its terminal first (its transcript's GET and watch tell; none: the terminal, then its first look)
    chatAvailable = true;
    startPaneRefresh();
    switchToChat(undefined, false);
  } else
    void (async () => {
      const startEpoch = epoch;
      await term.refresh();
      // Left (or suspended) while the first read was in flight: no history load against a gone view; a resume
      // looks at the terminal itself.
      if (destroyed || suspended || startEpoch !== epoch) return;
      void term.loadHistory().then((ok) => {
        if (ok) historyLoaded = true;
      });
      startPaneRefresh();
      void initChatAvailability();
    })();

  return {
    setMode(next, persist) {
      if (destroyed) return; // a late caller (an answer landing after the pane was left)
      if (suspended) {
        wanted = { mode: next, persist };
        return;
      } // under a drawer: as it resumes
      if (next === 'chat') switchToChat(undefined, persist);
      else switchToTerminal(persist);
    },
    suspend() {
      if (destroyed) return;
      suspended = true;
      epoch++;
      term.setHeld(true);
      if (paneRefreshTimer) clearInterval(paneRefreshTimer);
      paneRefreshTimer = null;
      stopPromptScreenPoll();
      dropPendingAnswer();
    },
    resume() {
      if (destroyed || !suspended) return;
      suspended = false;
      reader?.sync(); // no State reached it under the drawer
      showOutbox(); // what came of it there
      showCompactions();
      showTyping();
      showAnswered();
      term.setHeld(false);
      view.paneViewMode = mode;
      opts.showToggle(chatAvailable && !headless);
      opts.modeChanged();
      startPaneRefresh();
      updatePromptPanel();
      historyLoaded = false; // output may have scrolled into it under the drawer: the next look reads it again
      const w = wanted;
      wanted = null;
      if (w && w.mode !== mode) {
        // asked for under the drawer (a typing option's press landing)
        if (w.mode === 'chat') switchToChat(undefined, w.persist);
        else switchToTerminal(w.persist);
      } else if (mode === 'terminal') lookAtTerminal();
    },
    onState() {
      if (destroyed || suspended) return;
      reader?.sync();
      showOutbox();
      showCompactions();
      showTyping();
      showAnswered();
      updatePromptPanel(); // agent may have just become (un)blocked
      settlePendingAnswer(); // ...because a tapped answer landed
    },
    echo: headless ? () => {} : term.echo,
    answered(id, chat, post) {
      if (destroyed) return;
      // Tracked before the POST answers: the `working` push can beat its response.
      dropPendingAnswer();
      const pending: PendingAnswer = { prompt: id, back: !desk && !chat, sent: false, resumed: false, timer: null };
      pendingAnswer = pending;
      post.then(
        () => {
          if (pendingAnswer !== pending) return; // left, or a newer answer took over
          pending.sent = true;
          pending.timer = setTimeout(() => {
            if (pendingAnswer !== pending) return;
            dropPendingAnswer();
            showToast('Answer not confirmed', 'The prompt is still waiting. Check the terminal.');
          }, ANSWER_CONFIRM_MS);
          settlePendingAnswer();
        },
        () => {
          if (pendingAnswer === pending) dropPendingAnswer(); // not pressed: stay
        },
      );
    },
    async reread(current) {
      if (suspended) return; // under a drawer: the resume polls the prompt anew
      const reqEpoch = epoch;
      const live = await readPromptScreen();
      if (current() && !destroyed && !suspended && reqEpoch === epoch)
        renderPromptPanel(live?.parsed ?? null, live?.id ?? '');
    },
    toBottom() {
      if (destroyed || mode !== 'chat') return;
      pinned = true; // a scroll up on its way unpins it again
      held = false;
      chatEl.scrollTo({
        top: chatEl.scrollHeight,
        behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
      });
      reportJump();
    },
    toLine(read) {
      moved = performance.now(); // the ↑ N new goes from under the finger
      if (read) reader?.readAll();
      else {
        reader?.place();
        toLine();
      }
      reportJump();
    },
    destroy() {
      destroyed = true;
      reader?.destroy();
      listeners.abort();
      unsubscribe();
      if (paneRefreshTimer) clearInterval(paneRefreshTimer);
      stopPromptScreenPoll();
      dropPendingAnswer(); // left the pane: nothing to go back from
      term.destroy();
      chat.destroy();
    },
  };
}
