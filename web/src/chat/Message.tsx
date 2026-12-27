/** chat/Message.tsx — a chat's message and its menu (Repliable: a Desk's Reply and Add to to-do, Copy, Show raw
 *  text), the quote a reply shows (QuoteText, QuoteRef), and the way back to a quoted message or a to-do item's post
 *  (showTodoSource). */
import { ActionIcon, Menu, Text, UnstyledButton, useMenuContext, usePopoverContext } from '@mantine/core';
import {
  cloneElement,
  type HTMLAttributes,
  type ReactElement,
  type ReactNode,
  type SyntheticEvent,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { isOverlay } from '../app/routes.ts';
import { DESKTOP_QUERY } from '../shared/composer-keys.ts';
import { showToast } from '../shared/notify.ts';
import { icon } from '../shared/rows.tsx';
import { deskNamed, setTopic, store, useStore } from '../shared/store.ts';
import type { TodoSource } from '../transcript/conversation.ts';
import type { Cut } from '../transcript/notices.ts';
import { originalLine, type Quote, type QuoteOf, quoteLine } from '../transcript/quotes.ts';
import { AddTodo, DeskOf, Raw, ReplyTo } from './chat-context.ts';
import { copyAndSay } from './Markdown.tsx';

const REPLY_ICON = icon(
  <>
    <path d="M9 14 4 9l5-5" />
    <path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11" />
  </>,
);
const MORE_ICON = (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
    <circle cx="12" cy="5" r="2" />
    <circle cx="12" cy="12" r="2" />
    <circle cx="12" cy="19" r="2" />
  </svg>
);

/** A message of a chat and its menu (`of`: whose, `text`: its words). On a Desk (ReplyTo), Reply puts its quote line into
 *  the composer and Add to to-do (the orchestrator's: `of` you) sends its Add to to-do line; a pane's chat is read-only.
 *  Copy copies `copy` (its Markdown as written: its words, unless the caller says otherwise; a [yoicks] notice, and one
 *  with no words of its own, has Copy only), and, with prose in it (read as the menu opens), Show raw text shows that
 *  prose as written (Raw, Markdown.tsx), for an ordinary selection to copy as it is, until Show formatted. All from a
 *  tap on a phone (MenuOnTap), a right click on a PC (Mantine's Menu.ContextMenu) or its ⋮ (MoreButton), over its
 *  top-right corner beside the ↩ (a Desk's Reply at once), both shown on a PC's hover or keyboard focus (inside the
 *  message, so the mouse reaches them without leaving it; on their own background, over the text while shown), on a
 *  phone there for a screen reader only. On a link or a button, or with its text selected, a right click gives the
 *  browser's own menu instead. A phone's long press is the OS's: it selects words, with the OS's handles and Copy
 *  (Menu.ContextMenu would take it: no selection, no callout); a mouse selects as anywhere. Their Copy gives the text as
 *  shown. Its data-quote is that quote line: a reply's QuoteRef finds it by it. `goBack`: the user's own on a Desk, its Go
 *  back to before this…. `cut` and `mark`: what an interrupt did
 *  to it, and the words for it after its time (its data-cut and data-mark). */
/** How many messages' menus are open: the agent drawer's Escape closes the drawer only while none is (app/AgentDrawer.tsx). */
export let messageMenusOpen = 0;

export function Repliable({
  className,
  of,
  text,
  copy = text,
  time,
  cut,
  mark,
  goBack,
  children,
}: {
  className: string;
  of: Exclude<QuoteOf, 'todo' | 'agent' | 'add'>;
  text: string;
  copy?: string;
  time?: string;
  cut?: Cut;
  mark?: string;
  goBack?: () => void;
  children: ReactNode;
}) {
  const reply = useContext(ReplyTo);
  const todo = useContext(AddTodo);
  const [native, setNative] = useState(false);
  const el = useRef<HTMLDivElement>(null);
  const [prose, setProse] = useState(false); // prose in it as the menu opened: Show raw text
  const opener = useRef<Element | null>(null); // what had the focus as it opened
  const [raw, setRaw] = useState(false);
  const [opened, setOpened] = useState(false);
  // the menu its ⋮ opened (a keyboard's way), closed with the focus in it (Copy, Escape): back to the ⋮, not lost with it;
  // a Reply's, in the composer, stays there; a right click's or a tap's is left (the ⋮ focused would show it)
  const keepFocus = (): void => {
    const more = el.current?.querySelector<HTMLElement>('.chat-more');
    if (more && opener.current === more && document.activeElement?.closest('[role="menu"]'))
      more.focus({ preventScroll: true });
  };
  // open, as PaneHeader's ⋮: counted as it commits (no Escape meanwhile finds it shown and the drawer not told), and any
  // Escape closes it, the focus in it yet or not
  useLayoutEffect(() => {
    if (!opened) return;
    messageMenusOpen++;
    const onKey = (e: globalThis.KeyboardEvent): void => {
      if (e.key === 'Escape' && !e.isComposing) {
        keepFocus();
        setOpened(false);
      }
    };
    addEventListener('keydown', onKey, true);
    return () => {
      messageMenusOpen--;
      removeEventListener('keydown', onKey, true);
    };
  }, [opened]);
  if (!copy.trim())
    return (
      <div className={className} data-time={time} data-cut={cut} data-mark={mark}>
        {children}
      </div>
    );
  const quote = quoteLine(of, text); // a notice's too: an earlier reply to one still finds it
  // a Desk's, but the bridge's line or one of context lines alone (an Add to to-do's)
  const canReply = !!reply && of !== 'notice' && !!text.trim();
  const touch = !matchMedia(DESKTOP_QUERY).matches; // a phone or a tablet (composer-keys.ts): its long press stays the OS's
  // before the menu's own handlers see the press
  const press = (e: SyntheticEvent<HTMLDivElement>): void => {
    const sel = getSelection();
    setNative(
      !!(e.target as Element).closest('a, button') ||
        (!!sel && !sel.isCollapsed && e.currentTarget.contains(sel.anchorNode)),
    );
  };
  // a Desk's bubble: its flash's outline (QuoteRef) rounded too; a pane's chat's items stay square (a subagent's left rule)
  const msg = (
    // biome-ignore lint/a11y/noStaticElementInteractions: press() only notes what a press began on, no action
    <div
      ref={el}
      className={`group/msg relative ${reply ? 'rounded-[14px]' : ''} pointer-fine:select-text! data-flash:outline-2 data-flash:outline-offset-2 data-flash:outline-(--color-accent) ${className}`}
      data-quote={quote}
      data-time={time}
      data-cut={cut}
      data-mark={mark}
      onTouchStart={press}
      onMouseDown={press}
    >
      <Raw.Provider value={raw}>{children}</Raw.Provider>
      <div className={`absolute top-1 right-1 flex flex-row-reverse gap-1 ${BESIDE_COPY}`}>
        {canReply && (
          <ActionIcon
            className={`chat-reply ${CORNER}`}
            variant="default"
            size={28}
            aria-label="Reply"
            onClick={() => reply!(quote)}
          >
            {REPLY_ICON}
          </ActionIcon>
        )}
        <MoreButton />
      </div>
    </div>
  );
  return (
    <Menu
      position="bottom-start"
      returnFocus={false}
      opened={opened}
      onChange={setOpened}
      onOpen={() => {
        opener.current = document.activeElement;
        setProse(!!el.current!.querySelector('.chat-md, .chat-raw'));
      }}
      onClose={keepFocus}
    >
      {touch ? <MenuOnTap>{msg}</MenuOnTap> : <Menu.ContextMenu disabled={native}>{msg}</Menu.ContextMenu>}
      <Menu.Dropdown>
        {canReply && (
          <Menu.Item className="min-h-11" fz="md" data-action="reply" onClick={() => reply!(quote)}>
            Reply
          </Menu.Item>
        )}
        {of === 'you' && todo && (
          <Menu.Item className="min-h-11" fz="md" data-action="todo" onClick={() => todo(quoteLine('add', text))}>
            Add to to-do
          </Menu.Item>
        )}
        <Menu.Item className="min-h-11" fz="md" data-action="copy" onClick={() => copyAndSay(copy)}>
          Copy
        </Menu.Item>
        {prose && (
          <Menu.Item className="min-h-11" fz="md" data-action="raw" onClick={() => setRaw(!raw)}>
            {raw ? 'Show formatted' : 'Show raw text'}
          </Menu.Item>
        )}
        {goBack && <GoBack run={goBack} />}
      </Menu.Dropdown>
    </Menu>
  );
}

/** The user's own message's last item: the Desk goes on from before it, through its confirmation; between turns only, as ⋮'s Compact…. */
function GoBack({ run }: { run: () => void }) {
  const desk = useContext(DeskOf);
  const busy = useStore(() => ['working', 'blocked'].includes(deskNamed(desk)?.headless?.status ?? ''));
  return (
    <Menu.Item className="min-h-11" fz="md" data-action="go-back" disabled={busy} onClick={run}>
      Go back to before this…
      {busy && (
        <Text fz={12} c="dimmed">
          after this turn
        </Text>
      )}
    </Menu.Item>
  );
}

// ↩ and ⋮: shown on a PC's hover of the message or their own keyboard focus; on a phone there for a screen reader only
const CORNER =
  'opacity-0 group-hover/msg:opacity-100 focus-visible:opacity-100 focus-visible:outline-current pointer-coarse:sr-only';

/** A message's ⋮, beside its ↩: its menu, under it, a PC's way to it besides a right click. A right click or a tap
 *  points the menu elsewhere, so a click here points it back first. */
function MoreButton() {
  const reference = usePopoverContext().reference as (at: Element) => void;
  return (
    <Menu.Target>
      <ActionIcon
        className={`chat-more ${CORNER}`}
        variant="default"
        size={28}
        aria-label="Message actions"
        onClick={(e) => reference(e.currentTarget)}
      >
        {MORE_ICON}
      </ActionIcon>
    </Menu.Target>
  );
}

// a message whose words start with a code block: its ↩ and ⋮ left of the block's Copy (CodeCopy), level with it, not over it
const BESIDE_COPY =
  'group-has-[.chat-md>.chat-code-box:first-child>.chat-code-copy]/msg:top-3 group-has-[.chat-md>.chat-code-box:first-child>.chat-code-copy]/msg:right-12';

/** A phone's way to a message's menu: a tap opens it where it landed (as Menu.ContextMenu does for a right click),
 *  and the long press is left to the OS. Not a press held past a tap's 500 ms (should a click follow it), nor a tap
 *  that ends a text selection or closes a menu (read at its touchstart: by its click the browser may have dropped
 *  the selection, and the menu's click-outside, on the document, has closed it), nor one on a link or a button, nor on a
 *  code block (it shows the block's Copy: CodeCopy), nor on a summary (a long post's Show more: ChatItem.tsx's Folding). */
function MenuOnTap({ children }: { children: ReactElement<HTMLAttributes<HTMLDivElement>> }) {
  const menu = useMenuContext();
  // typed for an element, but Floating UI's: a virtual one too, the point Menu.ContextMenu gives it the same way
  const reference = usePopoverContext().reference as (at: object) => void;
  const start = useRef<{ at: number; ending: boolean } | null>(null);
  return cloneElement(children, {
    onTouchStart: (e) => {
      children.props.onTouchStart?.(e);
      // ponytail: a menu in the DOM, its 150 ms closing transition included, so a tap that soon after one closed is
      // dropped too (one more tap); its open state, kept across the chat's menus, would leak one unmounted open
      start.current = { at: e.timeStamp, ending: selected() || !!document.querySelector('[role="menu"]') };
    },
    onClick: (e) => {
      const s = start.current;
      start.current = null;
      if (
        s?.ending ||
        (s && e.timeStamp - s.at > 500) ||
        selected() ||
        (e.target as Element).closest('a, button, summary, .chat-code-box')
      )
        return; // a code block's tap: its Copy; a summary's (Show more): its own
      reference({
        getBoundingClientRect: () => DOMRect.fromRect({ x: e.clientX, y: e.clientY }),
        contextElement: e.currentTarget,
      });
      menu.openDropdown();
    },
  });
}

const selected = (): boolean => {
  const s = getSelection();
  return !!s && !s.isCollapsed;
};

// whose message a quote is (a to-do item's or an agent's: none, it isn't in the chat)
const QUOTE_LABEL: Record<QuoteOf, string> = {
  you: 'Orchestrator',
  me: 'You',
  notice: 'Yoicks',
  todo: 'To-do',
  agent: 'Agent',
  add: 'Add to to-do',
};

/** What a quote shows of what it quotes: `head` (whose, by default), then its excerpt (two lines at most). */
export const QuoteText = ({ q, head = QUOTE_LABEL[q.of] }: { q: Quote; head?: string }) => (
  <>
    <Text span display="block" fz={11} fw={700} opacity={0.8}>
      {head}
    </Text>
    <Text span fz={12} lh={1.35} lineClamp={2} className="wrap-anywhere">
      {q.excerpt}
    </Text>
  </>
);

/** On top of a reply's bubble: what it quotes. A tap scrolls the chat to that message (the nearest before it
 *  with that quote line) and marks it a moment; a to-do item's or an agent's isn't in the chat, so it is no button. */
export function QuoteRef({ q }: { q: Quote }) {
  const cls =
    'chat-quote-ref mb-1.5 last:mb-0 block w-full rounded-md border-l-3 border-white/60 bg-black/20 px-2 py-1 text-left';
  if (q.of === 'todo' || q.of === 'agent')
    return (
      <div className={cls} data-quote-of={q.of}>
        <QuoteText q={q} />
      </div>
    );
  return (
    <UnstyledButton
      className={cls}
      data-quote-of={q.of}
      aria-label={
        q.of === 'add'
          ? `Show the message added to the to-do list: ${q.excerpt}`
          : `Show the message replied to (${QUOTE_LABEL[q.of]}): ${q.excerpt}`
      }
      onClick={(e) => showOriginal(e.currentTarget, originalLine(q))}
    >
      <QuoteText q={q} />
    </UnstyledButton>
  );
}

// ponytail: found by its quote line, the nearest before the reply: of two messages alike in their first 100 characters
// (a worker's repeated status notice), the later one. The orchestrator reads only that line too; a reference of the
// item's own (its transcript line's uuid in the quote) would tell them apart.
function showOriginal(from: HTMLElement, line: string): void {
  const el = [...(from.closest('.chat-log')?.querySelectorAll<HTMLElement>('[data-quote]') ?? [])]
    .filter(
      (m) =>
        m.dataset.quote === line &&
        !m.contains(from) &&
        !!(m.compareDocumentPosition(from) & Node.DOCUMENT_POSITION_FOLLOWING),
    )
    .at(-1);
  if (!el) {
    const f = store.topic; // filtered out: the whole chat, then it
    if (f) {
      setTopic(f.desk, null);
      requestAnimationFrame(() => showOriginal(from, line));
      return;
    }
    showToast('Not in this chat', "The message replied to isn't in the part of the chat shown here.");
    return;
  }
  reveal(el);
}

// a message scrolled into the middle of its chat and marked a moment
function reveal(el: HTMLElement): void {
  el.scrollIntoView({
    block: 'center',
    behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
  });
  el.dataset.flash = '';
  setTimeout(() => {
    delete el.dataset.flash;
  }, 1600);
}

// the Desk's chat on show's last message with quote line `line` (or the question card of call `line`: TodoSource's lines)
const inDeskChat = (line: string): HTMLElement | undefined =>
  [...document.querySelectorAll<HTMLElement>('#screen .chat-log [data-quote], #screen .chat-log [data-call]')]
    .filter((m) => (m.dataset.quote ?? m.dataset.call) === line)
    .at(-1);

/** Takes the user to the post a to-do item of Desk `desk` came from (its row's Show in chat; `from`: transcript/conversation.ts's
 *  todoSource), as nav.ts's answerAgent does to a card: after `close` (the phone's drawer of Desks it was tapped in, the
 *  focus left where it is), on the next frame, the first of its lines the chat shows scrolled into the middle of the chat
 *  and marked a moment (a chat filtered to a topic shows all of it first). */
export function showTodoSource(desk: string, from: TodoSource, close?: (focus?: boolean) => void): void {
  const el = isOverlay(location.hash) ? undefined : from.lines.map(inDeskChat).find(Boolean);
  if (el) {
    close?.(false);
    requestAnimationFrame(() => reveal(el));
    return;
  }
  if (!isOverlay(location.hash) && store.topic?.desk === desk) {
    // filtered out: the whole chat, then it
    setTopic(desk, null);
    requestAnimationFrame(() => showTodoSource(desk, from, close));
    return;
  }
  showToast('Not in this chat', "The post it came from isn't in the part of the Desk's chat shown.");
}
