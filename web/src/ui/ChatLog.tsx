/**
 * ui/ChatLog.tsx — a chat log's items (Claude Code's transcript, TimelineItems) as React components on
 * Mantine's, drawn by pane-view.ts into its #chat-log. The engine keeps the element, the items' source,
 * and the scroll: this only draws, in a React root of its own on that element (under its own
 * MantineProvider, the app's theme), and synchronously (flushSync), so the engine measures and scrolls
 * the new DOM at once. A reset draws the log afresh (no <details> stays open across it); an append adds
 * to its end and leaves what is on show as it is (an open tool result stays open). The prose is
 * renderMarkdown's HTML, escaped (transcript.ts), in Mantine's Typography, each code block with a Copy over its top
 * right (CodeCopy); everything else is React's text. The class names the tests and e2e read (chat-item, chat-user, chat-assistant,
 * chat-result…) stay on their elements. On a Desk (createChatLog's `reply`) a message can be replied to
 * (Repliable): its quote goes into the composer, and a reply shows what it quotes on top (QuoteRef); an orchestrator's message
 * goes onto the to-do list with Add to to-do (createChatLog's `todo`: its Add to to-do line is sent as it is, and the
 * orchestrator works out the items, rules.md); and each message shows when it was sent (its transcript line's time: chatTime). A message an interrupt cut short says so
 * beside its time, as small and dim as it (transcript.ts's cuts): the user's "interrupted", the last words of the reply to it "cut off".
 * A Desk's post about its workers (its hidden thread tag) has its summary, or its workers' names, on top (ThreadHead).
 * A Desk's chat (createChatLog's `threads`) is its workers' threads too (store.ts's deskThreads): a worker's name in it opens,
 * on a PC, the thread that item is in (ui/Thread.tsx, beside it); and on a PC it can collapse them (store.threadsCollapsed):
 * then it keeps what threadItems leaves central, a line of a worker's event in place of each (EventRow: a post's summary,
 * a start) with what its thread has after it (RepliesLine).
 * It is its topics too (store.ts's deskTopics): a chip on top of a tagged post (TopicChip) filters it to one (store.topic):
 * then it shows that topic's items, a line in place of each run of the rest (Gap), and the user's messages no answer has come
 * to yet at its end.
 */
import { ActionIcon, Anchor, Box, Button, Code, Divider, Group, Image, MantineProvider, Menu, Paper, Text, Typography, UnstyledButton, useMenuContext, usePopoverContext } from '@mantine/core';
import { cloneElement, createContext, Fragment, memo, useContext, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type HTMLAttributes, type ReactElement, type ReactNode, type Ref, type SyntheticEvent } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { DESKTOP_QUERY } from '../composer-keys.ts';
import { openWorker, paneNamed, threadsShown } from '../nav.ts';
import { showToast } from '../notify.ts';
import { atChatEnd } from '../questions.ts';
import { isOverlay } from '../routes.ts';
import { deskThreads, deskTopics, findPane, openThread, sentThread, setDeskChat, setTopic, store, subscribe, threadKey, threadName } from '../store.ts';
import { theme, useWide } from '../theme.ts';
import { dueLabel } from '../todos.ts';
import { COMPACTION, cuts, inlineMarkdown, INSTRUCTION, isInterrupt, lastBlocked, oneLine, originalLine, parseQuote, parseRepo, parseTopic, quoteLine, renderMarkdown, splitNotices, splitThread, tagWorkers, WORKER_NOTICE, type AskQuestion, type Cut, type Quote, type QuoteOf, type Replies, type TimelineItem, type TodoEntry, type TodoSource } from '../transcript.ts';
import type { HeadlessCompaction, HeadlessOutgoing } from '../types.ts';
import { previewImage } from './Modals.tsx';
import { QuestionCard } from './QuestionCard.tsx';
import { StatusDot } from './Status.tsx';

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
  destroy(): void;
}

/** `desk`: an orchestrator's Desk, where its replies are bubbles too (the left ones); `reply`: its messages'
 *  Reply, which gets the message's quote line (transcript.ts's quoteLine); `todo`: an orchestrator message's Add to to-do,
 *  which gets its Add to to-do line; `undelivered`: an undelivered outbox entry's Resend (resend) and Dismiss;
 *  `interrupt`: the typing bubble's ■; `threads`: the Desk's name, whose chat this is: its items are that Desk's chat on
 *  show (store.ts's setDeskChat), its workers' threads. */
export function createChatLog(el: HTMLElement, { desk = false, reply, todo, undelivered, interrupt, threads }:
  { desk?: boolean; reply?: (quote: string) => void; todo?: (line: string) => void; undelivered?: (id: string, resend: boolean) => void; interrupt?: () => void; threads?: string } = {}): ChatLog {
  const root = createRoot(el);
  const self = {};
  let items: TimelineItem[] = [];
  const show = (next: TimelineItem[]): void => { items = next; if (threads) setDeskChat(self, { desk: threads, items }); };
  let outbox: HeadlessOutgoing[] = [];
  let compacted = new Map<string, HeadlessCompaction>();
  let typing: string | null = null;
  // the ids of the user items it has had, across resets (a capped tail may no longer hold an outbox entry's item)
  const had = new Set<string>();
  const note = (list: TimelineItem[]): number => { const n = had.size; for (const it of list) if (it.kind === 'user' && it.id) had.add(it.id); return had.size - n; };
  let drawn = 0; // each reset: a fresh tree
  let midnight: ReturnType<typeof setTimeout> | undefined;
  // what became of the messages drawn waiting (Outgoing), said once to a screen reader: read (taken, or its item here),
  // or not sent; one that only left the outbox (given back by an interrupt, dropped at a turn's end) says nothing.
  // A reset (a Clear's new session, a reconnect) empties it, so the log's text is its items alone again.
  let waiting: HeadlessOutgoing[] = [];
  let said = '';
  let told = 0; // each new saying: a new node in the region, so the same words are said again (a second "yes" read)
  const hear = (): void => {
    const now: string[] = [];
    for (const w of waiting) {
      const o = outbox.find((e) => e.id === w.id);
      const what = had.has(w.id) || o?.state === 'taken' ? 'Read by the Desk' : o?.state === 'undelivered' ? 'Not sent' : '';
      if (what) now.push(`${what}: ${oneLine(w.text).slice(0, 80)}`);
    }
    if (now.length) { said = now.join('. '); told++; }
    waiting = outbox.filter((o) => o.state === 'queued' && !had.has(o.id));
  };
  // the app's provider already wrote Mantine's variables and global classes: this one only gives the theme
  const draw = (): void => {
    hear(); // a Desk's alone has an outbox
    flushSync(() => root.render(
      <MantineProvider theme={theme} forceColorScheme="dark" withCssVariables={false} withGlobalClasses={false}>
        <ReplyTo value={reply ?? null}><AddTodo value={todo ?? null}><ThreadsOf value={threads ?? null}><InChat value>
          {/* first, so the log's last child stays its last item (or Typing); always there, so a change is heard */}
          {desk && <div className="sr-only" role="status"><span key={told}>{said}</span></div>}
          <Items key={drawn} log={el} items={items} outbox={outbox} had={had} compacted={compacted} desk={desk} undelivered={undelivered} busy={typing !== null} />
          {desk && <Typing label={typing} interrupt={interrupt} />}
        </InChat></ThreadsOf></AddTodo></ReplyTo>
      </MantineProvider>,
    ));
    // a Desk's times name the day once it isn't today: drawn again at midnight (a phone asleep then: as it wakes)
    if (!desk) return;
    clearTimeout(midnight);
    midnight = setTimeout(draw, new Date().setHours(24, 0, 0, 0) - Date.now());
  };
  return {
    reset(next) { show(next); note(next); drawn++; said = ''; draw(); },
    append(more) { show([...items, ...more]); note(more); draw(); },
    outbox(entries) { outbox = entries; draw(); },
    compactions(list) { compacted = new Map(list.map((c) => [c.id, c])); draw(); },
    taken(list) { if (note(list) && outbox.length) draw(); },
    typing(label) { if (label !== typing) { typing = label; draw(); } },
    // not during a React render (the pane's unmount calls this): after it
    destroy() { clearTimeout(midnight); setDeskChat(self, null); queueMicrotask(() => root.unmount()); },
  };
}

function Items({ log, items, outbox, had, compacted, desk, undelivered, busy }:
  { log: HTMLElement; items: TimelineItem[]; outbox: HeadlessOutgoing[]; had: Set<string>; compacted: Map<string, HeadlessCompaction>; desk: boolean; undelivered?: (id: string, resend: boolean) => void; busy: boolean }) {
  // a Desk's chat on a PC collapsing its threads: what threadItems leaves central (its own items: drawn with them)
  const threads = useContext(ThreadsOf);
  const collapsed = useSyncExternalStore(subscribe, () => store.threadsCollapsed);
  const wide = useWide();
  const t = useSyncExternalStore(subscribe, deskThreads);
  // filtered to a topic (store.topic): its items, the rest a line per run (Gap), the whole chat's otherwise
  const picked = useSyncExternalStore(subscribe, () => store.topic);
  const tp = useSyncExternalStore(subscribe, deskTopics);
  const topic = picked && threads && picked.desk === threads && tp?.items === items ? picked.slug : null;
  const split = !topic && collapsed && wide && threads && t?.desk === threads && t.items === items ? t : null;
  // collapsed or not, the log changes under a chat pinned to its end: the pin follows it, as for an image coming in
  // (pane-view.ts); a topic picked or left, the chat goes to its end (pinned there again)
  const mode = topic ? `#${topic}` : split ? 'split' : '';
  const was = useRef(mode);
  useLayoutEffect(() => {
    if (was.current === mode) return;
    if (was.current.startsWith('#') || mode.startsWith('#')) log.scrollTop = log.scrollHeight;
    was.current = mode;
    log.dispatchEvent(new Event('load'));
  }, [log, mode]);
  // an outbox entry the transcript has (an item with its id) is that item: never drawn twice
  const sent = outbox.filter((o) => !had.has(o.id));
  // nothing to show while its orchestrator works (a tail of hidden tool calls, a wake-up's first turn): its bubble alone
  if (!items.length && !sent.length) {
    const ends = desk && threads ? <EndAsks desk={threads} noticed={[]} /> : null;
    return busy ? ends : <><Text className="chat-empty" m="auto" fz={13} c="dimmed">No messages yet.</Text>{ends}</>;
  }
  const today = new Date().setHours(0, 0, 0, 0); // a new day draws the times again (a memo'd item keeps its own)
  const cut = cuts(items); // an interrupt appended later marks items before it: those are drawn again
  const list = split ? split.central : items;
  // an item's place in `items`: what an interrupt did to it is told there, but an interrupt's own line hides only under the
  // item that says so, and in the central list that may be in a thread now
  const at = split ? new Map(items.map((it, i) => [it, i])) : null;
  const cutOf = (it: TimelineItem, i: number): Cut | undefined => {
    if (!at) return cut.get(i);
    const j = at.get(it);
    const c = j === undefined ? undefined : cut.get(j);
    return c === 'mark' && list[i - 1] !== items[j! - 1] ? undefined : c;
  };
  const asks = desk ? lastBlocked(list) : null; // where a worker waiting on the user shows what it waits on
  // the panes those notices carry: the Desk's other blocked agents have theirs at the end
  const noticed = !asks || !threads ? [] : [...asks].flatMap(([i, at]) => {
    const it = list[i];
    const { before, after } = splitNotices(it.kind === 'user' ? it.text : '');
    return at.flatMap((j) => paneNamed(WORKER_NOTICE.exec([...before, ...after][j])?.[2] ?? '')?.paneId ?? []);
  });
  // each drawn by its place in `items` (appended only: a place is an item), whichever list (the central one drops a worker's
  // blocked notice as it goes on); a piece of a cut turn by its turn's, then its own count
  const pieces = new Map<TimelineItem, number>();
  const keyOf = (it: TimelineItem, i: number): string | number => {
    if (!at) return i;
    const j = at.get(it);
    if (j !== undefined) return j;
    const whole = split!.cutFrom.get(it)!;
    pieces.set(whole, (pieces.get(whole) ?? 0) + 1);
    return `${at.get(whole)}.${pieces.get(whole)}`;
  };
  // collapsed, a message sent to a thread (a reply in it: ui/Thread.tsx) waits there alone, unless the chat shows it too,
  // and counts under its thread's last line here as its transcript item will; one not sent stays in sight, with its Resend
  const owed = new Map<TimelineItem, Replies>();
  const shown = !split ? sent : sent.filter((o) => {
    const to = o.state === 'undelivered' ? null : sentThread(threads!, o.text);
    if (!to) return true;
    const line = (split.threads.get(to.key) ?? []).reduce<TimelineItem | null>((l, it) => (split.replies.has(it) ? it : l), null);
    const was = line && (owed.get(line) ?? split.replies.get(line)!);
    if (line && was) owed.set(line, { n: was.n + 1, last: Math.max(was.last ?? 0, o.at) });
    return to.central;
  });
  const draw = (it: TimelineItem, i: number): ReactNode => {
    const replies = owed.get(it) ?? split?.replies.get(it);
    const props = { item: it, desk, today, cut: cutOf(it, i), asks: asks?.get(i), compaction: it.kind === 'user' && it.id ? compacted.get(it.id) : undefined };
    return replies ? <WorkerEvent key={keyOf(it, i)} {...props} replies={replies} /> : <ChatItem key={keyOf(it, i)} {...props} />;
  };
  let rows: ReactNode[] = list.map(draw);
  if (topic) { // a run of items in other topics: a line; the user's messages no answer has come to yet stay in view, and
    // a worker's notice with its card of what it waits on
    rows = [];
    let out: ReactNode[] = [], from = 0;
    const gap = (): void => { if (out.length) rows.push(<Gap key={`gap${from}`} n={out.length}>{out}</Gap>); out = []; };
    list.forEach((it, i) => {
      const waits = tp!.pending.includes(it);
      if (!waits && !asks?.get(i)?.length && !tp!.of.get(it)!.includes(topic)) {
        if (!out.length) from = i;
        out.push(draw(it, i));
        return;
      }
      gap();
      rows.push(draw(it, i));
      if (waits) rows.push(<Text key={`wait${i}`} className="self-end" mt={-6} fz={11} c="dimmed" data-topic-pending="">Not in a topic until the Desk replies</Text>);
    });
    gap();
  }
  return (
    <>
      {rows}
      {desk && threads && <EndAsks desk={threads} noticed={noticed} />}
      {shown.map((o) => <Outgoing key={o.id} entry={o} today={today} act={undelivered} />)}
    </>
  );
}

/** A Desk's chat collapsing its threads: a worker's event, in its thread too (`replies`: what its thread has after it). A post
 *  with a summary or a start is one line (EventRow); a line that stays as it is (a wait on the user, its card under it) has
 *  that under it (RepliesLine). */
function WorkerEvent({ replies, ...props }: ItemProps & { replies: Replies }) {
  const { item, today } = props;
  const tag = item.kind === 'assistant' ? splitThread(item.text) : null;
  const names = tag ? tagWorkers(tag) : [], summary = tag?.summary ?? '';
  const started = item.kind === 'user' ? WORKER_NOTICE.exec(item.text) : null;
  if (names.length === 1) return <ItemOf value={item}><EventRow item={item} name={names[0]} words={{ __html: inlineMarkdown(summary) }} replies={replies} today={today} /></ItemOf>;
  if (started?.[1] === '[yoicks] started ') {
    return <ItemOf value={item}><EventRow item={item} name={started[2]} started={/\(pane ([^)]+)\)/.exec(started[3])?.[1]} replies={replies} today={today} /></ItemOf>;
  }
  const name = item.kind === 'user' ? WORKER_NOTICE.exec(splitNotices(item.text).before[0] ?? '')?.[2] : undefined;
  return <><ChatItem {...props} />{name && <RepliesLine item={item} name={name} replies={replies} today={today} className="self-center" />}</>;
}

/** One line of a worker's event in a Desk's chat collapsing its threads: its status dot (its worker's now; ended: a ring) and
 *  name (opening its thread at its end), what happened (a post's summary, `words`; a start, `started` its pane: with its
 *  purpose), its time, and under it what its thread has after it (RepliesLine). Marked while its thread is open beside the
 *  chat. */
function EventRow({ item, name, words, started, replies, today }:
  { item: TimelineItem; name: string; words?: { __html: string }; started?: string; replies: Replies; today: number }) {
  const desk = useContext(ThreadsOf)!;
  const { status, key, open } = useWorker(name);
  const shown = useSyncExternalStore(subscribe, () => !!key && store.thread?.desk === desk && store.thread.key === key);
  const purpose = useSyncExternalStore(subscribe, () => (started && store.appState?.purposes?.[started]) || '');
  const time = item.ts !== null ? chatTime(item.ts, today) : undefined;
  return (
    <div className={`chat-item chat-event -my-1 flex items-start gap-2.5 self-stretch rounded-lg px-2.5 py-1.5 hover:bg-(--color-surface) ${shown ? 'shadow-[inset_3px_0_0_var(--color-accent)]' : ''}`}
      data-event={key ?? name} data-open={shown || undefined}>
      <span className="mt-[7px]"><StatusDot status={status} /></span>
      <div className="min-w-0 flex-1">
        <div className="truncate text-[14px] leading-[1.45]">
          <UnstyledButton className="font-semibold underline-offset-2 hover:underline" fz="inherit" data-agent={name} onClick={open}>{name}</UnstyledButton>{' '}
          {words ? <span className="text-(--color-text-dim)" dangerouslySetInnerHTML={words} />
            : <span className="text-(--color-text-dim)">{`started${purpose ? ` — ${purpose}` : ''}`}</span>}
        </div>
        <RepliesLine item={item} name={name} replies={replies} today={today} />
      </div>
      {time && <span className="mt-0.5 shrink-0 text-[11px] text-(--color-text-dim)">{time}</span>}
    </div>
  );
}

/** Under a worker's event in a Desk's chat collapsing its threads: what its thread has after it, "N replies" (opening the
 *  thread there, the event outlined), and when the last one came; with nothing after it, "Open thread". */
function RepliesLine({ item, name, replies, today, className = '' }: { item: TimelineItem; name: string; replies: Replies; today: number; className?: string }) {
  const desk = useContext(ThreadsOf)!;
  const go = (): void => {
    const key = threadKey(desk, name, item);
    const at = key ? deskThreads()?.threads.get(key)?.indexOf(item) ?? -1 : -1;
    if (key) openThread(desk, key, at < 0 ? null : at);
  };
  const { n, last } = replies;
  return (
    <Group className={`chat-replies ${className}`} gap={8} wrap="nowrap" fz={12.5} c="dimmed">
      <Anchor component="button" type="button" fz="inherit" fw={650} data-action="thread-replies" onClick={go}>
        {n ? `${n} ${n === 1 ? 'reply' : 'replies'}` : 'Open thread'}</Anchor>
      {last !== null && <span>{`last ${chatTime(last, today)}`}</span>}
    </Group>
  );
}

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;

/** In a chat filtered to a topic: a run of `n` items of other topics, as a line saying so; a tap shows them (`children`),
 *  dimmed, under it, another hides them again. */
function Gap({ n, children }: { n: number; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Divider className="chat-gap self-stretch" variant="dashed" labelPosition="center" label={
        <UnstyledButton fz={11.5} c="dimmed" className="hover:text-(--color-text)" aria-expanded={open} data-action="topic-gap" onClick={() => setOpen(!open)}>
          {open ? 'Hide them again' : `${plural(n, 'message')} in other topics`}</UnstyledButton>
      } />
      {open && <div className="flex flex-col gap-2.5 self-stretch opacity-40" data-topic-peek="">{children}</div>}
    </>
  );
}

/** A topic of Desk `desk`'s chat, `# slug`: a tap filters the chat to it (store.ts's setTopic), or, filtered to it already,
  *  shows the whole chat again. */
export function TopicChip({ desk, slug }: { desk: string; slug: string }) {
  const on = useSyncExternalStore(subscribe, () => store.topic?.desk === desk && store.topic.slug === slug);
  return (
    <UnstyledButton className={`inline-flex h-5 max-w-full shrink-0 items-center gap-1 rounded-md border px-1.5 text-[12px] leading-none font-semibold whitespace-nowrap ${
      on ? 'border-(--color-accent)/60 bg-(--color-accent)/18' : 'border-(--color-border) bg-(--color-surface-2) hover:border-(--color-accent)/60'}`}
      data-topic={slug} aria-pressed={on} title={on ? 'Show the whole chat' : `Show only #${slug}`} onClick={() => setTopic(desk, on ? null : slug)}>
      <span className="font-bold text-(--color-accent)" aria-hidden="true">#</span><span className="min-w-0 truncate">{slug}</span>
    </UnstyledButton>
  );
}

/** A message of a Desk's outbox: sent, and not in its transcript yet. The user's bubble as the transcript's item will draw
 *  it, after the items (it is the latest), its images by their count after its time (their data stays in the bridge).
 *  Under it, in words, what became of it: while Claude Code holds it behind the turn running, a clock and what it waits for,
 *  its bubble a darker blue and no time yet (it comes with the transcript's item); where its child ended before taking it
 *  in, "Not sent" in the blocked color, with Resend, Copy and Dismiss beside it. Taken in: neither, a bubble as any other.
 *  A screen reader hears the change once, from createChatLog's live region. */
export function Outgoing({ entry, today, act }: { entry: HeadlessOutgoing; today: number; act?: (id: string, resend: boolean) => void }) {
  const waiting = entry.state === 'queued';
  const lost = entry.state === 'undelivered';
  const images = entry.images ? plural(entry.images, 'image') : '';
  const item: TimelineItem = { kind: 'user', text: entry.text.trim() || images, id: entry.id, sidechain: false, ts: waiting ? null : entry.at };
  const copy = (): void => {
    copyText(entry.text).then(() => showToast('Copied', ''), () => showToast('Not copied', 'This browser did not allow it.'));
  };
  return (
    <div className="chat-outbox contents" data-outbox={entry.state} data-id={entry.id}>
      <ChatItem item={item} desk today={today} note={entry.text.trim() && images ? images : undefined} waiting={waiting} />
      {waiting && (
        <Group className="max-w-[88%] self-end text-right" gap={4} wrap="nowrap" mt={-6} fz={11} c="dimmed" data-note="">
          {CLOCK_ICON}<span>Waiting — the Desk reads it after its current step</span>
        </Group>
      )}
      {lost && (
        <Group className="chat-outbox-actions self-end" gap={4} justify="flex-end" mt={-4}>
          <Text span fz={12} fw={600} c="blocked" mr={4} data-note="">Not sent</Text>
          {act && <>
            <Button variant="subtle" size="compact-sm" fz={12} data-action="resend" onClick={() => act(entry.id, true)}>Resend</Button>
            <Button variant="subtle" size="compact-sm" fz={12} color="gray" data-action="copy" onClick={copy}>Copy</Button>
            <Button variant="subtle" size="compact-sm" fz={12} color="gray" data-action="dismiss" onClick={() => act(entry.id, false)}>Dismiss</Button>
          </>}
        </Group>
      )}
    </div>
  );
}

// a waiting message's clock, drawn as Todos.tsx's SNOOZE_ICON, at its line's size
const CLOCK_ICON = (
  <svg className="shrink-0" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" />
  </svg>
);

// a waiting message's bubble: the accent darkened toward the chat's background, its white words clearer than on the accent
const WAITING_BG = 'color-mix(in srgb, var(--color-accent) 50%, var(--color-bg))';

/** A Desk's orchestrator at work (pane-view.ts: while its State says working), where its reply will come: a left bubble
 *  as its replies are, after the outbox (a message queued waits behind this turn), with three dots, what it is doing
 *  in its own words (`label`: its tool, "thinking…", "compacting…"), dim, and at its end ■ (`interrupt`), the turn's
 *  stop: on what it stops, just above the composer while the chat follows its end (a send brings it there), and away
 *  from Send, which a message written meanwhile still takes. Its width is its own, not its label's (cut short with an
 *  ellipsis), so ■ stays where the thumb found it as the label changes: 18rem, short of the chat's ↓ on a 390px phone,
 *  room for a tool and its argument. The dots pulse unless the user asks for less motion. A
 *  screen reader hears that it works from the Desk's live region (Pane.tsx), once, not each tool; ■ is a named button. */
function Typing({ label, interrupt }: { label: string | null; interrupt?: () => void }) {
  return label === null ? null : (
    <Paper className="chat-typing w-72 max-w-[92%] self-start rounded-[14px_14px_14px_4px]" withBorder bg="dark.7" px={12} py={8} data-typing="">
      <Group gap={8} wrap="nowrap">
        <span aria-hidden className="flex shrink-0 gap-1">
          {[0, 1, 2].map((i) => <span key={i} className={DOT} style={{ animationDelay: `${i * 160}ms` }} />)}
        </span>
        <Text span ff="monospace" fz={12} c="dimmed" truncate>{label}</Text>
        {/* as high as the label's line (18px), so the bubble is as tall with it as without; on a touch screen it takes taps
            on 44px around it, past what is drawn (its ::after, out of the box Mantine clips), inside the chat's 10px gaps.
            Its square is drawn, not a glyph (a font's ■ sits on its baseline, off the circle's middle): 8px in the 16px
            inside the border, so on whole pixels */}
        {interrupt && (
          <ActionIcon id="btn-desk-interrupt" className="ml-auto shrink-0 touch:overflow-visible touch:after:absolute touch:after:-inset-[14px]"
            variant="default" size="xs" radius="xl" c="blocked"
            aria-label="Interrupt" title="Interrupt: stop this turn (the message just sent comes back to the composer)" onClick={interrupt}>
            <svg width="8" height="8" viewBox="0 0 8 8" aria-hidden="true"><rect width="8" height="8" rx="1" fill="currentColor" /></svg>
          </ActionIcon>
        )}
      </Group>
    </Paper>
  );
}
const DOT = 'size-1.5 rounded-full bg-(--color-text-dim) motion-safe:animate-typing';

/** When a message was sent, in local time (the day too when not `today`'s): "18:00", "yesterday 09:05", "11/30 09:00". */
const chatTime = (ts: number, today: number): string => dueLabel(ts, today).text.replace(/^today /, '');

// a Desk message's time (its data-time): dim and small, as CSS content, so the message's text (a test's, Copy's, a
// mouse selection's) stays its words alone. After it, in the same letters, what an interrupt did to the message
// (its data-mark: cutMark). TIME_UNDER: on a line of its own under the bubble.
const TIME = 'after:text-[10px] after:leading-none after:text-(--color-text-dim) after:content-[attr(data-time)_attr(data-mark)]';
const TIME_UNDER = `${TIME} after:mt-1 after:block`;

// the prose: renderMarkdown's escaped HTML in Mantine's Typography (style.css's .chat-md tunes it for chat). Each code
// block's box gets its Copy (CodeCopy) through a portal, found once the HTML is in: React sets the HTML anew only when
// it changes, so the buttons stay.
function Markdown({ className = '', text }: { className?: string; text: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const html = renderMarkdown(text);
  const [boxes, setBoxes] = useState<HTMLElement[]>([]);
  useLayoutEffect(() => {
    const found = [...ref.current!.querySelectorAll<HTMLElement>('.chat-code-box')].filter((b) => b.textContent!.trim()); // an empty one: nothing to copy
    setBoxes((was) => (found.length || was.length ? found : was)); // none before or now: no second render
  }, [html]);
  return (
    <>
      <Typography ref={ref} className={`chat-md wrap-anywhere ${className}`} dangerouslySetInnerHTML={{ __html: html }} />
      {boxes.map((box, i) => createPortal(<CodeCopy box={box} />, box, String(i)))}
    </>
  );
}

/** A code block's Copy, over its box's top right: the block's text as written, without its ```lang line; a check for
 *  a moment once it is on the clipboard. Shown as a message's ↩ is, on a PC's hover (of the block) or keyboard focus,
 *  so it hides none of the code otherwise. A phone has no hover: a tap on the block shows it (data-shown; and opens
 *  no menu of the message, MenuOnTap), until a touch elsewhere; hidden, it takes no tap (the block's tap shows it). */
function CodeCopy({ box }: { box: HTMLElement }) {
  const [copied, setCopied] = useState(false);
  const [shown, setShown] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  useEffect(() => {
    if (matchMedia(DESKTOP_QUERY).matches) return; // a PC: its hover, as ↩
    const show = (): void => setShown(true);
    box.addEventListener('click', show);
    return () => box.removeEventListener('click', show);
  }, [box]);
  useEffect(() => {
    if (!shown) return;
    const hide = (e: Event): void => { if (!box.contains(e.target as Node)) setShown(false); };
    document.addEventListener('pointerdown', hide);
    return () => document.removeEventListener('pointerdown', hide);
  }, [box, shown]);
  const copy = (): void => {
    copyText(box.querySelector('code')?.textContent ?? '').then(() => {
      setCopied(true);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopied(false), 1500);
    }, () => showToast('Not copied', 'This browser did not allow it.'));
  };
  return (
    <ActionIcon className="chat-code-copy absolute top-1 right-1 opacity-0 group-hover/code:opacity-100 focus-visible:opacity-100 focus-visible:outline-current data-shown:opacity-100 pointer-coarse:not-data-shown:pointer-events-none"
      variant="default" size={28} c={copied ? 'done' : undefined} data-shown={shown || undefined}
      aria-label={copied ? 'Copied' : 'Copy code'} onClick={copy}>{copied ? COPIED_ICON : COPY_ICON}</ActionIcon>
  );
}

/** Puts `text` on the clipboard: the Clipboard API, else (a page over plain HTTP, no secure context, has no
 *  navigator.clipboard) a hidden textarea's text selected and copied with the old copy command, which this tap or
 *  click allows. Rejects when neither did. */
function copyText(text: string): Promise<void> {
  if (navigator.clipboard) return navigator.clipboard.writeText(text);
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.readOnly = true; // no phone keyboard
  ta.style.cssText = 'position:fixed;top:0;left:0;opacity:0;font-size:16px'; // in view: no scroll; 16px: iOS zooms in on less
  const back = document.activeElement;
  document.body.append(ta);
  ta.focus({ preventScroll: true });
  ta.select();
  ta.setSelectionRange(0, text.length); // iOS: select() alone selects nothing
  let ok = false;
  try { ok = document.execCommand('copy'); } catch { /* refused */ }
  ta.remove();
  if (back instanceof HTMLElement) back.focus({ preventScroll: true });
  return ok ? Promise.resolve() : Promise.reject(new Error('not copied'));
}

// A message an interrupt cut short says so where its time is, as quietly as its time (TIME): "08:53 · interrupted",
// the reply's "· cut off"; the word alone where no time shows (a pane's chat). Its bubble is a shade lighter, no more:
// the chat reads on past it.
const CUT = 'opacity-80';
const cutMark = (word: string, time?: string): string => (time ? ` · ${word}` : word);

// a subagent's turn: dimmed, a dashed rule on its left, its tag on top
const SIDECHAIN = 'chat-sidechain border-l-2 border-(--color-border) pl-2 opacity-85 [--tw-border-style:dashed]'; // the left edge only: no preflight, so border-dashed would dash every side
const SubTag = () => <Text span className="chat-sub-tag" display="inline-block" fz={10} c="dimmed" tt="uppercase" lts="0.04em" mb={3}>subagent</Text>;

// a tool call's card: the surface, its left edge in the tool's color (a question's: blocked)
// `call`: its tool_use id (data-call), which a jump to it finds it by (a question's: transcript.ts's activityPost), and marks it a moment (data-flash)
const Card = ({ className, edge, call, children }: { className: string; edge: string; call?: string; children: ReactNode }) => (
  <Paper className={`chat-item ${className} border-l-3 ${edge} data-flash:outline-2 data-flash:outline-offset-2 data-flash:outline-(--color-accent)`} data-call={call} withBorder radius={8} px={10} py={7} bg="dark.7">{children}</Paper>
);
const ToolName = ({ children }: { children: string }) => <Text span className="chat-tool-name" ff="monospace" fz={12} fw={650} c="working">{children}</Text>;

/** One item: a user turn (its notices, its bubble, its images; Claude Code's own where a turn was interrupted: a dim
 *  "interrupted", unless the message over it says so; `cut`: what an interrupt did to this item), the assistant's words (on a Desk, a
 *  bubble too), a thinking block, a tool call (a question, a to-do list) or its result. `waiting`: an outbox entry Claude Code
 *  holds yet (Outgoing), its bubble darker. `compaction`: what the compaction this item marks did to the context. `asks`:
 *  its notices (by position: splitNotices' before, then after) a worker's card of what it waits on goes under (WorkerAsks).
 *  The workers it names open the threads it is in (ItemOf). */
export const ChatItem = memo(function ChatItem(props: ItemProps) {
  return <ItemOf value={props.item}><ItemBody {...props} /></ItemOf>;
});

interface ItemProps { item: TimelineItem; desk?: boolean; today: number; cut?: Cut; note?: string; waiting?: boolean; compaction?: HeadlessCompaction; asks?: number[] }

function ItemBody({ item, desk = false, today, cut, note, waiting = false, compaction, asks }: ItemProps) {
  const sub = item.sidechain ? SIDECHAIN : ''; // after a space: Tailwind never finds a class written right before ${…}
  const tag = item.sidechain ? <SubTag /> : null;
  const time = desk && item.ts !== null ? chatTime(item.ts, today) : undefined;
  switch (item.kind) {
    case 'user': {
      // interrupted (or an outbox entry's note: Outgoing): its mark after its time, under its last part (its images, else its words)
      const sent = cut === 'sent';
      const mark = sent ? cutMark('interrupted', time) : note ? cutMark(note, time) : undefined;
      // the images sent with it: under its words, or alone (the bridge sends only data: URLs)
      const images = item.images?.length ? (
        <Group className={`chat-item chat-user chat-images max-w-[88%] self-end ${sub} ${time || sent ? `${TIME} after:basis-full after:text-right` : ''}`}
          gap={6} justify="flex-end" data-time={time} data-cut={sent ? cut : undefined} data-mark={mark}>
          {item.images.map((src, i) => (
            <UnstyledButton key={i} className={`chat-image-open max-w-full ${sent ? CUT : ''}`} aria-label="View image" onClick={() => previewImage(src, 'image')}>
              <Image className="chat-image" src={src} alt="image" mah={160} maw="100%" w="auto" fit="contain" radius={10} />
            </UnstyledButton>
          ))}
        </Group>
      ) : null;
      if (images && !item.text.trim()) return images;
      const { text } = item;
      // where a compaction cut the conversation, or one failed: a divider across the chat
      const compact = images ? null : COMPACTION.exec(text);
      if (compact) return <Compaction m={compact} figures={compaction} time={time} sub={sub} />;
      // where a turn was interrupted: a dim line, as the bridge's notices are; none under a message that says so itself
      if (isInterrupt(item)) {
        return cut === 'mark' ? null : (
          <Text component="div" className={`chat-item self-center ${sub} ${time ? `${TIME} after:ml-1.5` : ''}`} fz={12} c="dimmed" ta="center"
            data-interrupted="" data-time={time}>interrupted</Text>
        );
      }
      // the user's turn: its time (and its mark) under its images, else under its words
      const [own, ownMark] = images ? [] : [time, mark];
      const bubble = (t: string): ReactNode => {
        const q = parseQuote(t); // a reply: what it quotes on top, then its words
        const tp = parseTopic(q ? q.body : t); // the topic it was sent under, and the repository it is about: dim lines over its words
        const r = parseRepo(tp ? tp.body : q ? q.body : t);
        const words = r ? r.body : tp ? tp.body : q ? q.body : t;
        return (
          <Repliable className={`chat-item chat-user max-w-[88%] self-end ${sub} ${own || ownMark ? `${TIME_UNDER} after:text-right` : ''}`} of="me" text={words}
            time={own} cut={ownMark ? cut : undefined} mark={ownMark}>
            {tag}
            <Paper className={`chat-bubble rounded-[14px_14px_4px_14px] ${sent ? CUT : ''}`} bg={waiting ? WAITING_BG : 'accent'} c="white" px={12} py={8}>
              {q && <QuoteRef q={q} />}
              {tp && <Text fz={11} opacity={0.8} mb={2} fw={600} data-sent-topic={tp.slug}>{`# ${tp.slug}`}</Text>}
              {r && <Text fz={11} opacity={0.8} mb={2} className="chat-repo wrap-anywhere" data-repo={r.path}>{`In ${r.path}`}</Text>}
              {words ? <Markdown text={words} /> : null}
            </Paper>
          </Repliable>
        );
      };
      const { before, body, after } = splitNotices(text);
      if (!before.length && !after.length) return <>{bubble(text)}{images}</>;
      // the bridge's notices: dim lines, not the user's; under a worker's last, while it waits on the user, what it waits on
      const notices = (ls: string[], from: number): ReactNode => ls.map((l, i) => (
        <Fragment key={i}>
          <Repliable className={`chat-item chat-notice self-center max-w-full ${sub}`} of="notice" text={l}>
            {INSTRUCTION.test(l) ? <Instruction text={l} time={time} /> : (
              <Text component="div" className={`whitespace-pre-wrap wrap-anywhere ${time ? `${TIME} after:ml-1.5` : ''}`} fz={12} c="dimmed" ta="center"
                data-time={time}><Notice line={l} /></Text>
            )}
          </Repliable>
          {asks?.includes(from + i) && <WorkerAsks name={WORKER_NOTICE.exec(l)![2]} />}
        </Fragment>
      ));
      return <>{notices(before, 0)}{body ? bubble(body) : null}{notices(after, before.length)}{images}</>;
    }
    case 'assistant': {
      // the last it said before an interrupt: "cut off" after its time
      const cutOff = cut === 'reply';
      const mark = cutOff ? cutMark('cut off', time) : undefined;
      // a Desk's replies are left bubbles, opposite the user's; a post about its workers without its tag, its heading on top
      if (desk) {
        const { names, summary, body, topic } = splitThread(item.text);
        const head = summary || names.length || topic ? <ThreadHead names={names} summary={summary} topic={topic} whole={(!names.length && !topic) || !body.trim()} /> : null;
        return (
          <Repliable className={`chat-item chat-assistant max-w-[92%] self-start ${sub} ${time || cutOff ? TIME_UNDER : ''}`} of="you" text={body.trim() ? body : summary}
            time={time} cut={cutOff ? cut : undefined} mark={mark}>
            {tag}
            <Paper className={`rounded-[14px_14px_14px_4px] ${cutOff ? CUT : ''}`} withBorder bg="dark.7" px={12} py={8}>{head}{body.trim() && <Markdown text={body} />}</Paper>
          </Repliable>
        );
      }
      return (
        <div className={`chat-item chat-assistant self-stretch ${sub} ${cutOff ? TIME_UNDER : ''}`} data-cut={cutOff ? cut : undefined} data-mark={mark}>
          {tag}<Markdown className={cutOff ? CUT : ''} text={item.text} />
        </div>
      );
    }
    case 'thinking':
      return (
        <div className={`chat-item chat-thinking-wrap ${sub}`}>
          <Disclosure className="chat-thinking text-[13px] text-(--color-text-dim)" summary={<i>Thinking</i>}>
            <Box className="chat-thinking-body mt-1 whitespace-pre-wrap wrap-anywhere"
              dangerouslySetInnerHTML={{ __html: inlineMarkdown(item.text) + (item.truncated ? '<span class="chat-more">…</span>' : '') }} />
          </Disclosure>
        </div>
      );
    case 'tool_use':
      // AskUserQuestion is a question card (read-only here; the answer panel, ui/PromptPanel.tsx, answers it)
      if (item.name === 'AskUserQuestion' && item.ask?.length) {
        return (
          <Card className={`chat-tool chat-ask ${sub}`} edge="border-l-(--color-blocked)" call={item.id}>
            <Group className={time ? `${TIME} after:ml-auto` : undefined} gap={8} align="baseline" data-time={time}><ToolName>Question</ToolName></Group>
            <AskQuestions ask={item.ask} />
          </Card>
        );
      }
      return (
        <Card className={`chat-tool ${sub}`} edge="border-l-(--color-working)">
          <Group className="chat-tool-head" gap={8} align="baseline">
            <ToolName>{item.name}</ToolName>
            {item.summary ? <Text span className="chat-tool-summary break-all" ff="monospace" fz={12} c="dimmed">{item.summary}</Text> : null}
          </Group>
          {item.name === 'TodoWrite' && item.todos ? <Todos todos={item.todos} /> : null}
        </Card>
      );
    case 'tool_result':
      return (
        <div className={`chat-item chat-result-wrap ${sub}`}>
          <Disclosure className={`chat-result text-[12px] ${item.isError ? 'chat-result-error' : ''}`}
            summary={<Text span ff="monospace" inherit c={item.isError ? 'blocked' : 'dimmed'}>{item.isError ? 'Error' : 'Result'}</Text>}>
            <Code block className={`chat-result-body mt-[5px] max-h-[40vh] overflow-auto rounded-md border bg-[#0d0f13] px-2.5 py-2 text-[12px] leading-[1.4] whitespace-pre-wrap wrap-anywhere text-[#bcbcbc] ${item.isError ? 'border-(--color-blocked)' : 'border-(--color-border)'}`}>
              {item.text + (item.truncated ? '\n… (truncated)' : '')}
            </Code>
          </Disclosure>
        </div>
      );
  }
}

// a Desk's Reply (createChatLog's `reply`); none elsewhere: a pane's chat is read-only
const ReplyTo = createContext<((quote: string) => void) | null>(null);
// a Desk's Add to to-do (createChatLog's `todo`)
const AddTodo = createContext<((line: string) => void) | null>(null);
/** The Desk whose chat (or one of its threads: ui/Thread.tsx) the items are of (createChatLog's `threads`); none: a pane's. */
export const ThreadsOf = createContext<string | null>(null);
// the item drawn (ChatItem): the threads it is in
const ItemOf = createContext<TimelineItem | null>(null);
// drawn in a chat log (createChatLog), not a worker's thread (ui/Thread.tsx): a post's topics show there (ThreadHead)
const InChat = createContext(false);

/** Worker `name` as an item of a Desk's chat names it: its thread there (the one the item is in, else its latest; null: none
 *  or a pane's chat); its status now, a ring for one ended (a name used again: its earlier thread's worker is gone); and
 *  what a click on its name does (nav.ts's openWorker: on a PC that thread, else the agent). */
function useWorker(name: string): { status: string; key: string | null; open: () => void } {
  const desk = useContext(ThreadsOf);
  const item = useContext(ItemOf);
  const key = useSyncExternalStore(subscribe, () => (desk ? threadKey(desk, name, item) : null));
  const status = useSyncExternalStore(subscribe, () =>
    (key && deskThreads()?.latest.get(name) !== key ? 'stopped' : paneNamed(name)?.agent?.status ?? 'stopped'));
  return { status, key, open: () => openWorker(name, desk, key) };
}

const COPY_ICON = (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect width="13" height="13" x="9" y="9" rx="2" /><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
  </svg>
);
const COPIED_ICON = (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M20 6 9 17l-5-5" />
  </svg>
);

const REPLY_ICON = (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M9 14 4 9l5-5" /><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11" />
  </svg>
);

/** A message a Desk can reply to (`of`: whose, `text`: its words): Reply puts its quote line into the
 *  composer, Add to to-do (the orchestrator's: `of` you) sends its Add to to-do line, Copy copies its words (a [yoicks]
 *  notice has Copy only). Both from a tap on a phone (MenuOnTap) or
 *  a right click on a PC (Mantine's Menu.ContextMenu), Reply also from the ↩ over its top-right corner, shown on a PC's hover or keyboard
 *  focus (inside the message, so the mouse reaches it without leaving it; on its own background, over the
 *  text while shown), on a phone there for a screen reader only. On a link or a button, or with its text
 *  selected, the browser's own menu instead. A phone's long press is the OS's: it selects words, with the OS's
 *  handles and Copy (Menu.ContextMenu would take it: no selection, no callout); a mouse selects as anywhere.
 *  Its data-quote is that quote line: a reply's QuoteRef finds it by it. `cut` and `mark`: what an interrupt did to it, and
 *  the words for it after its time (its data-cut and data-mark). */
function Repliable({ className, of, text, time, cut, mark, children }:
  { className: string; of: Exclude<QuoteOf, 'todo' | 'agent' | 'add'>; text: string; time?: string; cut?: Cut; mark?: string; children: ReactNode }) {
  const reply = useContext(ReplyTo);
  const todo = useContext(AddTodo);
  const [native, setNative] = useState(false);
  if (!reply || !text.trim()) return <div className={className} data-time={time} data-cut={cut} data-mark={mark}>{children}</div>;
  const quote = quoteLine(of, text); // a notice's too: an earlier reply to one still finds it
  const canReply = of !== 'notice'; // the bridge's line: Copy only
  const touch = !matchMedia(DESKTOP_QUERY).matches; // a phone or a tablet (composer-keys.ts): its long press stays the OS's
  // before the menu's own handlers see the press
  const press = (e: SyntheticEvent<HTMLDivElement>): void => {
    const sel = getSelection();
    setNative(!!(e.target as Element).closest('a, button') || (!!sel && !sel.isCollapsed && e.currentTarget.contains(sel.anchorNode)));
  };
  const copy = (): void => {
    copyText(text).then(() => showToast('Copied', ''), () => showToast('Not copied', 'This browser did not allow it.'));
  };
  const msg = (
    <div className={`group/msg relative rounded-[14px] pointer-fine:select-text! data-flash:outline-2 data-flash:outline-offset-2 data-flash:outline-(--color-accent) ${className}`}
      data-quote={quote} data-time={time} data-cut={cut} data-mark={mark} onTouchStart={press} onMouseDown={press}>
      {children}
      {canReply && <ActionIcon className={`chat-reply absolute top-1 right-1 opacity-0 group-hover/msg:opacity-100 focus-visible:opacity-100 focus-visible:outline-current pointer-coarse:sr-only ${BESIDE_COPY}`}
        variant="default" size={28} aria-label="Reply" onClick={() => reply(quote)}>{REPLY_ICON}</ActionIcon>}
    </div>
  );
  return (
    <Menu position="bottom-start" returnFocus={false}>
      {touch ? <MenuOnTap>{msg}</MenuOnTap> : <Menu.ContextMenu disabled={native}>{msg}</Menu.ContextMenu>}
      <Menu.Dropdown>
        {canReply && <Menu.Item className="min-h-11" fz="md" data-action="reply" onClick={() => reply(quote)}>Reply</Menu.Item>}
        {of === 'you' && todo && <Menu.Item className="min-h-11" fz="md" data-action="todo" onClick={() => todo(quoteLine('add', text))}>Add to to-do</Menu.Item>}
        <Menu.Item className="min-h-11" fz="md" data-action="copy" onClick={copy}>Copy</Menu.Item>
      </Menu.Dropdown>
    </Menu>
  );
}

// a message whose words start with a code block: its ↩ left of the block's Copy (CodeCopy), level with it, not over it
const BESIDE_COPY = 'group-has-[.chat-md>.chat-code-box:first-child>.chat-code-copy]/msg:top-3 group-has-[.chat-md>.chat-code-box:first-child>.chat-code-copy]/msg:right-12';

/** A phone's way to a message's menu: a tap opens it where it landed (as Menu.ContextMenu does for a right click),
 *  and the long press is left to the OS. Not a press held past a tap's 500 ms (should a click follow it), nor a tap
 *  that ends a text selection or closes a menu (read at its touchstart: by its click the browser may have dropped
 *  the selection, and the menu's click-outside, on the document, has closed it), nor one on a link or a button, nor on a
 *  code block (it shows the block's Copy: CodeCopy). */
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
      if (s?.ending || (s && e.timeStamp - s.at > 500) || selected() || (e.target as Element).closest('a, button, .chat-code-box')) return; // a code block's tap: its Copy
      reference({ getBoundingClientRect: () => DOMRect.fromRect({ x: e.clientX, y: e.clientY }), contextElement: e.currentTarget });
      menu.openDropdown();
    },
  });
}

const selected = (): boolean => { const s = getSelection(); return !!s && !s.isCollapsed; };

// whose message a quote is (a to-do item's or an agent's: none, it isn't in the chat)
const QUOTE_LABEL: Record<QuoteOf, string> = { you: 'Orchestrator', me: 'You', notice: 'Yoicks', todo: 'To-do', agent: 'Agent', add: 'Add to to-do' };

/** What a quote shows of what it quotes: `head` (whose, by default), then its excerpt (two lines at most). */
export const QuoteText = ({ q, head = QUOTE_LABEL[q.of] }: { q: Quote; head?: string }) => (
  <>
    <Text span display="block" fz={11} fw={700} opacity={0.8}>{head}</Text>
    <Text span fz={12} lh={1.35} lineClamp={2} className="wrap-anywhere">{q.excerpt}</Text>
  </>
);

/** On top of a reply's bubble: what it quotes. A tap scrolls the chat to that message (the nearest before it
 *  with that quote line) and marks it a moment; a to-do item's or an agent's isn't in the chat, so it is no button. */
function QuoteRef({ q }: { q: Quote }) {
  const cls = 'chat-quote-ref mb-1.5 last:mb-0 block w-full rounded-md border-l-3 border-white/60 bg-black/20 px-2 py-1 text-left';
  if (q.of === 'todo' || q.of === 'agent') return <div className={cls} data-quote-of={q.of}><QuoteText q={q} /></div>;
  return (
    <UnstyledButton className={cls} data-quote-of={q.of}
      aria-label={q.of === 'add' ? `Show the message added to the to-do list: ${q.excerpt}` : `Show the message replied to (${QUOTE_LABEL[q.of]}): ${q.excerpt}`}
      onClick={(e) => showOriginal(e.currentTarget, originalLine(q))}><QuoteText q={q} /></UnstyledButton>
  );
}

// ponytail: found by its quote line, the nearest before the reply: of two messages alike in their first 100 characters
// (a worker's repeated status notice), the later one. The orchestrator reads only that line too; a reference of the
// item's own (its transcript line's uuid in the quote) would tell them apart.
function showOriginal(from: HTMLElement, line: string): void {
  const el = [...(from.closest('.chat-log')?.querySelectorAll<HTMLElement>('[data-quote]') ?? [])]
    .filter((m) => m.dataset.quote === line && !m.contains(from) && !!(m.compareDocumentPosition(from) & Node.DOCUMENT_POSITION_FOLLOWING)).at(-1);
  if (!el) {
    const f = store.topic; // filtered out: the whole chat, then it
    if (f) { setTopic(f.desk, null); requestAnimationFrame(() => showOriginal(from, line)); return; }
    showToast('Not in this chat', "The message replied to isn't in the part of the chat shown here.");
    return;
  }
  reveal(el);
}

// a message scrolled into the middle of its chat and marked a moment
function reveal(el: HTMLElement): void {
  el.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  el.dataset.flash = '';
  setTimeout(() => { delete el.dataset.flash; }, 1600);
}

/** The Desk's chat on screen shows its orchestrator's message `text` (a post's words) and marks it a moment: a thread's
 *  reference to a post about several workers (ui/Thread.tsx). False: not in the part of the chat shown. */
export function showInDeskChat(text: string): boolean {
  const el = inDeskChat(quoteLine('you', text));
  if (el) reveal(el);
  return !!el;
}

// the Desk's chat on show's last message with quote line `line` (or the question card of call `line`: TodoSource's lines)
const inDeskChat = (line: string): HTMLElement | undefined =>
  [...document.querySelectorAll<HTMLElement>('#screen .chat-log [data-quote], #screen .chat-log [data-call]')].filter((m) => (m.dataset.quote ?? m.dataset.call) === line).at(-1);

/** Takes the user to the post a to-do item of Desk `desk` came from (its row's Show in chat; `from`: transcript.ts's
 *  todoSource), as nav.ts's answerAgent does to a card: after `close` (the phone's drawer of Desks it was tapped in, the
 *  focus left where it is), on the next frame, the first of its lines the chat shows scrolled into the middle of the chat
 *  and marked a moment. A PC's chat collapsing its threads draws a worker's post as a line, or in its thread alone: its
 *  thread then, opened at it (as the line's replies open it; a turn cut there into pieces, at its piece). Recent activity's
 *  rows take the chat to theirs the same way (ui/Activity.tsx, transcript.ts's activityPost). */
export function showTodoSource(desk: string, from: TodoSource, close?: (focus?: boolean) => void): void {
  const el = isOverlay(location.hash) ? undefined : from.lines.map(inDeskChat).find(Boolean);
  if (el) {
    close?.(false);
    requestAnimationFrame(() => reveal(el));
    return;
  }
  if (!isOverlay(location.hash) && store.topic?.desk === desk) { // filtered out: the whole chat, then it
    setTopic(desk, null);
    requestAnimationFrame(() => showTodoSource(desk, from, close));
    return;
  }
  const t = threadsShown(desk) ? deskThreads() : null;
  // a turn about several workers (a wake-up's notices): the thread of the one it is about (`agent`)
  const keys = t?.desk === desk ? t.keysOf.get(from.post) ?? [] : [];
  const key = keys.find((k) => threadName(k) === from.agent) ?? keys[0];
  if (key) openThread(desk, key, t!.threads.get(key)!.findIndex((it) => it === from.post || t!.cutFrom.get(it) === from.post));
  else showToast('Not in this chat', "The post it came from isn't in the part of the Desk's chat shown.");
}

/** A native <details> whose summary has a ▸ (▾ while open) before it, and no marker of the browser's:
 *  the chat's thinking and tool results, the answer panel's terminal. Its state is the element's own (an
 *  open one stays open while the log grows). */
export function Disclosure({ className, summary, children, ref }: { className: string; summary: ReactNode; children: ReactNode; ref?: Ref<HTMLDetailsElement> }) {
  return (
    <details ref={ref} className={`group ${className}`}>
      <summary className="list-none text-(--color-text-dim) hover:text-(--color-text) before:content-['▸_'] group-open:before:content-['▾_'] [&::-webkit-details-marker]:hidden">
        {summary}
      </summary>
      {children}
    </details>
  );
}

/** A notice line: a worker's name in it is a link-like button that opens that worker (useWorker: on a PC, in a Desk's chat,
 *  its thread). */
export function Notice({ line }: { line: string }) {
  const m = WORKER_NOTICE.exec(line);
  return m ? <>{m[1]}<NoticeName name={m[2]} />{m[3]}</> : <>{line}</>;
}

function NoticeName({ name }: { name: string }) {
  const { open } = useWorker(name);
  return (
    <Anchor component="button" type="button" className="chat-notice-agent py-1 underline-offset-2 hover:text-(--color-text)" underline="always" inherit
      data-agent={name} onClick={open}>{name}</Anchor>
  );
}

/** On top of a Desk's post about its workers (its thread or topic tag: transcript.ts's splitThread): in a Desk's chat its
 *  topics first (TopicChip: a tap filters the chat to one), then each worker's status dot and name (a button that opens it,
 *  as a notice's), then the summary on one line, cut short (all of it on hover): beside the names while 8rem are left
 *  there, else on a line of its own, as names that don't fit go on to the next. Elsewhere (a pane's chat) a post about one
 *  worker without a summary (a small follow-up) has none: it reads as any.
 *  `whole`: the summary may be all its post says (no words under it, or a tag whose names don't read, its words alone): it
 *  wraps, never cut short, as a phone has no hover. */
function ThreadHead({ names, summary, topic, whole }: { names: string[]; summary: string; topic?: string; whole: boolean }) {
  const chat = useContext(InChat);
  const desk = useContext(ThreadsOf);
  const item = useContext(ItemOf);
  // its topics in the Desk's chat on show (a worker's is known there), else its tag's
  const slugs = useSyncExternalStore(subscribe, () => {
    const t = deskTopics();
    return desk && chat && (names.length || topic) ? ((t?.desk === desk && item && t.of.get(item)) || (topic ? [topic] : names)).join(' ') : '';
  });
  if (!summary && names.length < 2 && !slugs) return null;
  return (
    <div className="chat-thread mb-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[13px]" data-thread={names.join(' ')}>
      {slugs && slugs.split(' ').map((s) => <TopicChip key={s} desk={desk!} slug={s} />)}
      {names.map((n) => <WorkerName key={n} name={n} />)}
      {summary && <span className={`min-w-32 flex-1 basis-0 text-(--color-text-dim) ${whole ? 'wrap-anywhere' : 'truncate'}`} title={summary} dangerouslySetInnerHTML={{ __html: inlineMarkdown(summary) }} />}
    </div>
  );
}

/** A worker's name with its status now (none in the State, or its thread's worker gone: ended, a ring), opening it
 *  (useWorker); one wider than the heading wraps. */
function WorkerName({ name }: { name: string }) {
  const { status, open } = useWorker(name);
  return (
    <UnstyledButton className="inline-flex min-w-0 max-w-full items-center gap-1.5 text-left font-semibold underline-offset-2 hover:underline" fz="inherit"
      data-agent={name} onClick={open}><StatusDot status={status} /><span className="min-w-0 wrap-anywhere">{name}</span></UnstyledButton>
  );
}

/** Under the chat's last status notice of worker `name`, which says it turned blocked (transcript.ts's lastBlocked), while
 *  the State has it blocked still: what it waits on, as a card answered there (QuestionCard.tsx). Nothing read, or the
 *  worker moved on: nothing, the notice alone. */
function WorkerAsks({ name }: { name: string }) {
  const paneId = useSyncExternalStore(subscribe, () => { const p = paneNamed(name); return p?.agent?.status === 'blocked' ? p.paneId : ''; });
  return paneId ? <QuestionCard paneId={paneId} name={name} at="notice" /> : null;
}

/** At the end of Desk `desk`'s chat, after its items: the cards of its account's blocked agents no notice in it carries (one
 *  started by hand, one whose watch ended, one whose notice waits behind the Desk's question, every one after a Clear or in a fresh session), and of those whose
 *  card was drawn here (a notice coming in later leaves it: questions.ts's atChatEnd). `noticed`: the panes the notices carry. */
function EndAsks({ desk, noticed }: { desk: string; noticed: string[] }) {
  const ids = useSyncExternalStore(subscribe, () => (store.appState?.orchestrators.find((o) => o.name === desk)?.agents ?? [])
    .filter((id) => findPane(id)?.pane?.agent?.status === 'blocked' && (!noticed.includes(id) || atChatEnd(id))).join(' '));
  return ids ? ids.split(' ').map((id) => {
    const p = findPane(id);
    return <QuestionCard key={id} paneId={id} name={p?.pane.agent?.herdrName || p?.tab.label || id} at="end" />;
  }) : null;
}

/** Where a compaction cut its conversation (the bridge's line at its transcript's boundary), with what it did to the
 *  context once its Desk's State says it (`figures`: none on a pane's chat, nor for one older than its last 20), or where
 *  a /compact failed and why, in the warnings' orange: a rule across the chat, the words in its middle. */
function Compaction({ m, figures, time, sub }: { m: RegExpExecArray; figures?: HeadlessCompaction; time?: string; sub: string }) {
  const { auto, failed, why } = m.groups!;
  const context = figures?.to == null ? '' : ` · context ${figures.from == null ? '' : `${pct(figures.from)} → `}${pct(figures.to)}`;
  const words = failed ? `Compaction failed${why ? `: ${why}` : ''}` : `Compacted${auto ?? ''}${context}`;
  return (
    <Divider className={`chat-item chat-compaction self-stretch ${sub}`} data-compaction={failed ? 'failed' : 'done'} color={failed ? 'blocked' : undefined}
      labelPosition="center" classNames={{ label: 'whitespace-normal' }} label={
        <Text span fz={12} c={failed ? 'blocked' : 'dimmed'} ta="center" className={`max-w-[85%] wrap-anywhere ${time ? `${TIME} after:ml-1.5` : ''}`} data-time={time}>{words}</Text>
      } />
  );
}

const pct = (n: number): string => `${Math.round(n)}%`;

/** A schedule's instruction in its wake-up (one notice of all its lines: splitNotices): on one line, cut to the chat's
 *  width, until a tap shows it as written. */
function Instruction({ text, time }: { text: string; time?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <Text component="div" className={`${open ? 'whitespace-pre-wrap wrap-anywhere' : 'flex items-baseline justify-center'} ${time ? `${TIME} after:ml-1.5 after:shrink-0` : ''}`}
      fz={12} c="dimmed" ta="center" data-time={time}>
      <UnstyledButton className={`hover:text-(--color-text) ${open ? '' : 'min-w-0 truncate'}`} fz="inherit" aria-expanded={open}
        data-instruction={open ? 'open' : ''} onClick={() => setOpen(!open)}>{open ? text : oneLine(text)}</UnstyledButton>
    </Text>
  );
}

// a to-do's mark and its look: done struck through and dim with a green ✓, the one in progress ▸ in blue
const TODO: Record<string, { mark: string; text: string; color: string }> = {
  completed: { mark: '✓', text: 'text-(--color-text-dim) line-through', color: 'text-(--color-done)' },
  in_progress: { mark: '▸', text: 'text-(--color-text)', color: 'text-(--color-working)' },
};

function Todos({ todos }: { todos: TodoEntry[] }) {
  return (
    <ul className="chat-todos mt-1.5 text-[13px]">
      {todos.map((t, i) => {
        const look = TODO[t.status] ?? { mark: '○', text: '', color: '' };
        return (
          <li key={i} className={`todo-${t.status} flex gap-[7px] py-0.5 ${look.text}`}>
            <span className={`todo-mark w-[1em] shrink-0 ${look.color || 'text-(--color-text-dim)'}`}>{look.mark}</span>{t.content}
          </li>
        );
      })}
    </ul>
  );
}

function AskQuestions({ ask }: { ask: AskQuestion[] }) {
  return (
    <>
      {ask.map((q, qi) => (
        <div key={qi} className="ask-q mt-1.5">
          {q.header ? <Text span display="inline-block" fz={10} c="dimmed" tt="uppercase" lts="0.04em">{q.header}</Text> : null}
          <Text className="ask-q-text wrap-anywhere" fz={14} mt={2} mb={6}>{q.question}</Text>
          <ul className="ask-opts-static">
            {q.options.map((op, oi) => (
              <li key={oi} className="ask-opt-static flex items-baseline gap-2 py-[3px] text-[13px]">
                <span className="ask-opt-num">{oi + 1}</span>
                <span className="ask-opt-label">{op.label}</span>
                {op.description ? <span className="ask-opt-desc">{op.description}</span> : null}
              </li>
            ))}
          </ul>
        </div>
      ))}
    </>
  );
}
