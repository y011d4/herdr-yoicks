/**
 * ui/Thread.tsx — a worker's thread, on a PC a column at the right of its Desk's chat (#thread-pane: App.tsx's third column,
 * style.css's PC block): what the Desk's chat has about that worker (store.ts's deskThreads, over the items the chat on show
 * has: no watch of its own), drawn with the chat's own items (ChatLog.tsx's ChatItem). Opened by a worker's name in the chat
 * or on a to-do item, a summary line's "N replies" (that line brought into view and outlined), its row's Thread
 * (Dashboard.tsx's AgentRow), the column's Ended today; the same row again, ✕ or Escape closes it, and so does another Desk
 * on show (a drawer or Settings over its Desk only cover it). Its head: the Desk, the
 * worker's name and status (ended: no longer running, or a name used again since), its purpose, and while it runs Screen
 * (its drawer) and herdr ↗. What a worker waits on is answered in the Desk's chat, never here (no card under a notice); a
 * post about several workers is a line pointing at it there. Under it, while its worker runs, a composer of its own
 * (Pane.tsx's ThreadComposer): a message to the Desk about the worker, which lands here (its quote files it here), waiting
 * until the Desk takes it in (its outbox entry, drawn as the chat draws it: sentThread tells which are this thread's).
 */
import { ActionIcon, Badge, Button, CloseButton, Group, Text, UnstyledButton } from '@mantine/core';
import { useEffect, useLayoutEffect, useRef, useSyncExternalStore } from 'react';
import { shownStatus } from '../dashboard-group.ts';
import { answerAgent, focusInHerdr, paneNamed, showAgent } from '../nav.ts';
import { showToast } from '../notify.ts';
import { undelivered } from '../pane-view.ts';
import { closeThread, deskThreads, sentThread, store, subscribe, threadName } from '../store.ts';
import { agentQuote, cuts, parseQuote, quoteLine, splitThread, type TimelineItem } from '../transcript.ts';
import { dueLabel } from '../todos.ts';
import { ChatItem, Outgoing, showInDeskChat, ThreadsOf } from './ChatLog.tsx';
import { icon, orchestratorLabel } from './Dashboard.tsx';
import { ThreadComposer } from './Pane.tsx';
import { StatusBadge } from './Status.tsx';
import { useSheetEscape } from './sheet.ts';

const NEAR_END_PX = 60; // scrolled this close to its end, it follows what comes

// Escape closes it, but one typed in a field outside it is that field's (the composer, a question's Type something)
function escape(): void {
  const at = document.activeElement;
  if (at instanceof HTMLElement && !at.closest('#thread-pane') && (at.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(at.tagName))) return;
  closeThread();
}

/** The thread open for Desk `desk` (the one on show), beside its chat, while that chat is on show; `covered`: an overlay is
 *  over it (an agent's drawer, Settings), which takes the keyboard and Escape. */
export function ThreadPane({ desk, covered }: { desk: string | null; covered: boolean }) {
  const open = useSyncExternalStore(subscribe, () => store.thread);
  const t = useSyncExternalStore(subscribe, deskThreads);
  const state = useSyncExternalStore(subscribe, () => store.appState);
  const shown = !!open && !!desk && open.desk === desk && t?.desk === desk;
  useSheetEscape(shown && !covered ? escape : null);
  // another Desk on show: it is that Desk's chat now
  useEffect(() => { if (open && desk && open.desk !== desk) closeThread(); }, [open, desk]);
  const body = useRef<HTMLDivElement>(null);
  const end = useRef(true);
  const list = shown ? t!.threads.get(open!.key) ?? [] : [];
  // opened (again): at its item, else its end
  useLayoutEffect(() => {
    const el = body.current;
    if (!el) return;
    const at = open?.at == null ? null : el.querySelector<HTMLElement>(`[data-thread-item="${open.at}"]`);
    if (at) at.scrollIntoView({ block: 'start' });
    else el.scrollTop = el.scrollHeight;
    end.current = !at;
  }, [open?.seq, shown]);
  const o = state?.orchestrators.find((x) => x.name === desk);
  // its messages the transcript doesn't have yet
  const had = new Set(shown ? t!.items.flatMap((it) => (it.kind === 'user' && it.id ? [it.id] : [])) : []);
  const sent = shown ? (o?.headless?.outbox ?? []).filter((e) => !had.has(e.id) && sentThread(desk!, e.text)?.key === open!.key) : [];
  // what comes while it is at its end
  useLayoutEffect(() => { if (end.current && body.current) body.current.scrollTop = body.current.scrollHeight; }, [list.length, sent.length]);
  if (!shown) return null;
  const name = threadName(open.key);
  const pane = paneNamed(name);
  // a name used again: this thread's worker is gone; none in the chat yet (its row's Thread): the one running
  const running = !!pane && (t.latest.get(name) ?? name) === open.key;
  const purpose = running ? state?.purposes?.[pane.paneId] : undefined;
  const today = new Date().setHours(0, 0, 0, 0);
  const at = new Map(t.items.map((it, i) => [it, i]));
  const cut = cuts(t.items);
  return (
    <aside id="thread-pane" aria-label={`Thread: ${name}`} inert={covered} data-thread={open.key}
      className="flex h-full min-h-0 flex-col border-l border-(--color-border) bg-(--color-bg)">
      <header className="shrink-0 border-b border-(--color-border) bg-(--color-surface) px-4 pt-2 pb-2.5">
        <Group gap={8} wrap="nowrap">
          <Text fz={11} c="dimmed" truncate className="min-w-0 flex-1">{`Thread · ${orchestratorLabel(o)}`}</Text>
          {running && <Button size="compact-xs" variant="default" data-action="thread-screen" onClick={() => showAgent(pane.paneId)}>Screen</Button>}
          {running && <ActionIcon variant="default" size={22} data-action="thread-herdr" aria-label="Open in herdr" title="Open in herdr"
            onClick={() => focusInHerdr(pane.paneId)}>{icon(<path d="M7 17 17 7M8 7h9v9" />, 13)}</ActionIcon>}
          <CloseButton id="btn-thread-close" aria-label="Close the thread" className="-mr-1.5" onClick={closeThread} />
        </Group>
        <Group gap={8} wrap="nowrap" mt={2}>
          <Text fw={700} fz={17} truncate id="thread-name">{name}</Text>
          {running ? <StatusBadge status={pane.agent!.status} small />
            : <Badge size="sm" radius="xl" bg="dark.6" c="dimmed" fw={600} tt="none" className="shrink-0" data-ended="">ended</Badge>}
        </Group>
        {purpose && <Text fz={13} c="dimmed" lineClamp={2} title={purpose} className="thread-purpose">{purpose}</Text>}
      </header>
      <ThreadsOf value={desk}>
        <div ref={body} id="thread-log" className="chat-log" onScroll={(e) => { const el = e.currentTarget; end.current = el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_END_PX; }}>
          {list.length || sent.length ? list.map((it, i) => {
            const j = at.get(it);
            const c = j === undefined ? undefined : cut.get(j);
            return (
              <div key={i} data-thread-item={i} className="flex flex-col gap-2.5 rounded-xl outline-offset-4 data-at:outline-2 data-at:outline-(--color-accent)"
                data-at={i === open.at || undefined}>
                {isSeveral(it) ? <ElsewhereRef item={it} today={today} />
                  // an interrupt's own line where the item over it here says so
                  : <ChatItem item={it} desk today={today} cut={c === 'mark' && list[i - 1] !== t.items[j! - 1] ? undefined : c} />}
              </div>
            );
          }) : <Text className="chat-empty" m="auto" fz={13} c="dimmed">{`Nothing about ${name} in this chat yet.`}</Text>}
          {sent.map((e) => <Outgoing key={e.id} entry={e} today={today} act={undelivered(desk)} />)}
        </div>
      </ThreadsOf>
      {running && pane.agent!.status === 'blocked' && <AnswerInChat paneId={pane.paneId} />}
      {running ? (
        <ThreadComposer key={open.key} desk={desk} label={orchestratorLabel(o)} name={name} paneId={pane.paneId} locked={!!o?.headless?.pending}
          quote={agentQuote({ name, purpose: purpose ?? null, paneId: pane.paneId, status: shownStatus(pane, store.seenDone) || 'unknown' })}
          sent={() => { end.current = true; if (body.current) body.current.scrollTop = body.current.scrollHeight; }} />
      ) : <Text className="shrink-0 border-t border-(--color-border) px-4 py-2.5" fz={12} c="dimmed" data-thread-note="">
        Its worker has ended: write about it in the Desk&apos;s chat.</Text>}
    </aside>
  );
}

// a post about several workers: in full in the Desk's chat
const isSeveral = (it: TimelineItem): boolean => it.kind === 'assistant' && splitThread(it.text).names.length > 1;

/** In a thread, a post about several workers (its tag names them): a line pointing at it in the Desk's chat, where it is in
 *  full, its words cut short; a click brings it into view there. */
function ElsewhereRef({ item, today }: { item: TimelineItem; today: number }) {
  const { names, summary, body } = splitThread((item as { text: string }).text);
  const words = body.trim() ? body : summary; // as its message in the chat quotes itself; none: a tag alone, its names
  const excerpt = (words.trim() && parseQuote(quoteLine('you', words))?.excerpt) || names.join(', ');
  const time = item.ts !== null ? dueLabel(item.ts, today).text.replace(/^today /, '') : '';
  return (
    // a tag alone has no words to find it by in the chat: a line, no button
    <UnstyledButton component={words.trim() ? 'button' : 'div'} className={`chat-item self-stretch rounded-lg bg-(--color-surface) px-2.5 py-1.5 text-left enabled:hover:bg-(--color-surface-2) ${words.trim() ? '' : 'cursor-default'}`}
      data-thread-ref="" onClick={words.trim() ? () => { if (!showInDeskChat(words)) showToast('Not in this chat', "That post isn't in the part of the Desk's chat shown."); } : undefined}>
      <Text fz={11} fw={700} c="dimmed" tt="uppercase" lts="0.04em">{`↗ In the Desk chat${time ? ` · ${time}` : ''} · ${names.join(', ')}`}</Text>
      <Text fz={13} lh={1.4} lineClamp={2} className="wrap-anywhere">{excerpt}</Text>
    </UnstyledButton>
  );
}

/** A blocked worker's thread, over its composer: what it waits on is answered in the Desk's chat, its card there (never a
 *  second one here: what was given and who sends it would be two), so a line that takes the chat to it (nav.ts's answerAgent:
 *  the card opened, at the chat's top and marked). */
function AnswerInChat({ paneId }: { paneId: string }) {
  return (
    <div className="flex shrink-0 items-center gap-2 border-t border-(--color-border) bg-(--color-blocked)/8 px-4 py-2" data-thread-asks="">
      <Text fz={13} fw={600} c="blocked" className="min-w-0 flex-1" truncate>Waiting on you</Text>
      <Button size="compact-sm" color="blocked" className="shrink-0" data-action="thread-answer" onClick={() => answerAgent(paneId)}>Answer in the chat</Button>
    </div>
  );
}
