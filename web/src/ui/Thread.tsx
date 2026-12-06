/**
 * ui/Thread.tsx — a worker's thread, on a PC a column at the right of its Desk's chat (#thread-pane: App.tsx's third column,
 * style.css's PC block), on a phone a sheet over that chat, the whole screen, on a history entry of its own (Back and its ←
 * close it, the chat as it was under it): what the Desk's chat has about that worker (store.ts's deskThreads, over the items the chat on show
 * has: no watch of its own), drawn with the chat's own items (ChatLog.tsx's ChatItem). Opened by a worker's name in the chat
 * or on a to-do item, a summary line's "N replies" (that line brought into view and outlined), its row's Thread
 * (Dashboard.tsx's AgentRow), the column's Ended today, a worker's name in Recent activity; the same row again, its ←
 * or Escape closes it, and so does another Desk on show (a drawer or Settings over its Desk only cover it). On a PC it
 * takes the place of the right pane's Recent activity (ui/Activity.tsx), which its ← Activity goes back to and its ⇥ folds
 * to a strip, and has a handle on its left edge that resizes it (ui/Resize.tsx; the pane's one width). Its head: the Desk, the
 * worker's name and status (ended: no longer running, or a name used again since), its purpose, and while it runs Screen
 * (its drawer) and on a PC herdr ↗. What a worker waits on is answered in the Desk's chat, never here (no card under a notice); a
 * post about several workers is a line pointing at it there. Under it, while its worker runs, a composer of its own
 * (Pane.tsx's ThreadComposer): a message to the Desk about the worker, which lands here (its quote files it here), waiting
 * until the Desk takes it in (its outbox entry, drawn as the chat draws it: sentThread tells which are this thread's).
 */
import { ActionIcon, Badge, Button, CloseButton, Drawer, Group, Text, UnstyledButton } from '@mantine/core';
import { useMediaQuery } from '@mantine/hooks';
import { useEffect, useLayoutEffect, useRef, useSyncExternalStore, type ReactNode } from 'react';
import { FOLD_QUERY, newSince, setFolded, useActivity, useFolded } from '../activity.ts';
import { shownStatus } from '../dashboard-group.ts';
import { answerAgent, focusInHerdr, paneNamed, showAgent } from '../nav.ts';
import { showToast } from '../notify.ts';
import { undelivered } from '../pane-view.ts';
import { closeThread, deskThreads, openThread, sentThread, store, subscribe, threadName, type DeskThreads, type OpenThread } from '../store.ts';
import { useWide, WIDE_QUERY } from '../theme.ts';
import { agentQuote, cuts, parseQuote, quoteLine, splitThread, type TimelineItem } from '../transcript.ts';
import { dueLabel } from '../todos.ts';
import { ActivityPane, ActivityStrip, BackToActivity, FoldButton, useLook } from './Activity.tsx';
import { ChatItem, Outgoing, showInDeskChat, ThreadsOf } from './ChatLog.tsx';
import { icon, orchestratorLabel } from './Dashboard.tsx';
import { closeDeskDrawer } from './DeskDrawer.tsx';
import { ThreadComposer } from './Pane.tsx';
import { PANELS, ResizeHandle } from './Resize.tsx';
import { StatusBadge } from './Status.tsx';
import { historySheet, useSheetEscape } from './sheet.ts';

const NEAR_END_PX = 60; // scrolled this close to its end, it follows what comes

// Escape closes it, but one typed in a field outside it is that field's (the composer, a question's Type something)
function escape(): void {
  const at = document.activeElement;
  if (at instanceof HTMLElement && !at.closest('#thread-pane') && (at.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(at.tagName))) return;
  closeThread();
}

// A phone's thread (below WIDE_QUERY) is a sheet over the chat, on a history entry of its own (sheet.ts), so Back closes it,
// and Back onto it (from its Screen, the agent's drawer) shows it again. It opens as a PC's does (store.thread); opened from
// the drawer of Desks, it hides that one, which Back shows again (sheet.ts's open). Its entry is made as it opens, on a phone
// only: a PC's open one closes as the window narrows (ThreadPane), never given an entry over whatever is on top by then.
const sheet = historySheet('thread');
let synced: OpenThread | null = null; // the thread last seen here
subscribe(() => {
  const t = store.thread;
  if (t === synced) return;
  const opened = !synced;
  synced = t;
  const name = t && `${t.desk}\n${t.key}`;
  if (name && opened && !matchMedia(WIDE_QUERY).matches) sheet.open(name); // (shown again from its entry: open already)
  else if (name) sheet.rename(name); // another thread in its place: what Back onto its entry shows
  else sheet.close(false); // none open: nothing; the focus is Mantine's to give back
});
sheet.subscribe(() => {
  const s = sheet.get();
  if (!s) closeThread();
  else if (!store.thread) openThread(...(s.name.split('\n') as [string, string]));
});

/** The thread open for Desk `desk` (the one on show), while that chat is on show: on a PC beside it, on a phone a sheet over
 *  it, the whole screen; `covered`: an overlay is over it (an agent's drawer, Settings), which takes the keyboard and Escape. */
export function ThreadPane({ desk, covered }: { desk: string | null; covered: boolean }) {
  const open = useSyncExternalStore(subscribe, () => store.thread);
  const t = useSyncExternalStore(subscribe, deskThreads);
  const shown = !!open && !!desk && open.desk === desk && t?.desk === desk;
  useSheetEscape(shown && !covered ? escape : null);
  // another Desk on show: it is that Desk's chat now
  useEffect(() => { if (open && desk && open.desk !== desk) closeThread(); }, [open, desk]);
  const phone = !useWide();
  // a PC's open thread as the window narrows (a tablet turned): it has no entry to go Back over, so it closes
  useLayoutEffect(() => { if (phone && store.thread && !sheet.get()) closeThread(); }, [phone]);
  // a PC's right pane where no thread is open: the Desk's Recent activity (ui/Activity.tsx), or its strip, folded (this
  // device's choice; none made: a window too narrow for it beside the chat). A thread opened while it is folded opens it.
  const roomy = useMediaQuery(FOLD_QUERY, true, { getInitialValueInEffect: false });
  const fold = useFolded() ?? !roomy;
  useEffect(() => { if (shown && !phone && fold) setFolded(false); }, [shown, phone, fold]);
  const listed = !phone && !shown && !fold && !covered; // its list in view
  const state = useSyncExternalStore(subscribe, () => store.appState);
  const act = useActivity(phone ? null : desk, listed, state);
  const from = useLook(desk, act, listed);
  const n = newSince(act, act.mark?.seen ?? 0); // what came since the user last looked, for the strip and a thread's way back
  const pane = shown ? <Thread desk={desk} open={open} t={t} covered={covered} phone={phone} n={n} /> : null;
  // a closing sheet keeps what it showed, as it goes, inert
  const last = useRef<ReactNode>(null);
  if (!phone) {
    if (pane || !desk) return pane;
    return fold ? <ActivityStrip n={n} /> : <ActivityPane desk={desk} act={act} from={from} covered={covered} />;
  }
  if (pane) last.current = pane;
  return (
    <Drawer.Root opened={shown} onClose={closeThread} position="right" size="100%" closeOnEscape={false} lockScroll={false}
      transitionProps={{ duration: 200 }} scrollAreaComponent={Fill} classNames={{ inner: 'thread-sheet-inner', content: 'thread-sheet' }}>
      <Drawer.Content aria-label={`Thread: ${threadName(open?.key ?? '')}`}>
        {/* where the focus starts: not ← (its ring would show), nor the composer (the keyboard would come up) */}
        <div className="absolute size-0 outline-none" tabIndex={-1} data-autofocus />
        {/* its surface still takes a tap, its controls none */}
        <div className="contents" inert={!shown}>{last.current}</div>
      </Drawer.Content>
    </Drawer.Root>
  );
}

// the sheet's one child, in place of Mantine's scroll area (100vh tall): the thread fills it
const Fill = ({ children }: { children?: ReactNode }) => <div className="flex h-full min-h-0 flex-col">{children}</div>;

// `n`: what came on the Desk since the user last looked at its Recent activity (a PC's way back to it says so)
function Thread({ desk, open, t, covered, phone, n }: { desk: string; open: OpenThread; t: DeskThreads; covered: boolean; phone: boolean; n: string }) {
  const state = useSyncExternalStore(subscribe, () => store.appState);
  const body = useRef<HTMLDivElement>(null);
  const end = useRef(true);
  const top = useRef(0); // its last scrollTop: only a scroll up leaves the end (its lines wrapping anew as it narrows never do)
  const list = t.threads.get(open.key) ?? [];
  // opened (again): at its item, else its end
  useLayoutEffect(() => {
    const el = body.current;
    if (!el) return;
    const at = open.at == null ? null : el.querySelector<HTMLElement>(`[data-thread-item="${open.at}"]`);
    if (at) at.scrollIntoView({ block: 'start' });
    else el.scrollTop = el.scrollHeight;
    end.current = !at;
  }, [open.seq]);
  const o = state?.orchestrators.find((x) => x.name === desk);
  // its messages the transcript doesn't have yet
  const had = new Set(t.items.flatMap((it) => (it.kind === 'user' && it.id ? [it.id] : [])));
  const sent = (o?.headless?.outbox ?? []).filter((e) => !had.has(e.id) && sentThread(desk, e.text)?.key === open.key);
  // what comes while it is at its end
  useLayoutEffect(() => { if (end.current && body.current) body.current.scrollTop = body.current.scrollHeight; }, [list.length, sent.length]);
  // and as it is resized (its handle, the window), its lines wrapping anew
  useEffect(() => {
    const el = body.current!;
    const seen = new ResizeObserver(() => { if (end.current) el.scrollTop = el.scrollHeight; });
    seen.observe(el);
    return () => seen.disconnect();
  }, []);
  const name = threadName(open.key);
  const pane = paneNamed(name);
  // a name used again: this thread's worker is gone; none in the chat yet (its row's Thread): the one running
  const running = !!pane && (t.latest.get(name) ?? name) === open.key;
  const purpose = running ? state?.purposes?.[pane.paneId] : undefined;
  const today = new Date().setHours(0, 0, 0, 0);
  const at = new Map(t.items.map((it, i) => [it, i]));
  const cut = cuts(t.items);
  const head = (
    <>
      <Group gap={8} wrap="nowrap">
        {/* a PC's: back to Recent activity, the pane's own view, which it took the place of */}
        {!phone && <BackToActivity n={n} />}
        <Text fz={11} c="dimmed" truncate className="min-w-0 flex-1">{phone ? `Thread · ${orchestratorLabel(o)}` : '· Thread'}</Text>
        {running && <Button size="compact-xs" variant="default" data-action="thread-screen" onClick={() => showAgent(pane.paneId)}>Screen</Button>}
        {/* a PC's: on a phone it would switch the PC's herdr out of sight */}
        {running && !phone && <ActionIcon variant="default" size={22} data-action="thread-herdr" aria-label="Open in herdr" title="Open in herdr"
          onClick={() => focusInHerdr(pane.paneId)}>{icon(<path d="M7 17 17 7M8 7h9v9" />, 13)}</ActionIcon>}
        {!phone && <FoldButton />}
      </Group>
      <Group gap={8} wrap="nowrap" mt={2}>
        <Text fw={700} fz={17} truncate id="thread-name">{name}</Text>
        {running ? <StatusBadge status={pane.agent!.status} small />
          : <Badge size="sm" radius="xl" bg="dark.6" c="dimmed" fw={600} tt="none" className="shrink-0" data-ended="">ended</Badge>}
      </Group>
      {purpose && <Text fz={13} c="dimmed" lineClamp={2} title={purpose} className="thread-purpose">{purpose}</Text>}
    </>
  );
  return (
    <aside id="thread-pane" aria-label={`Thread: ${name}`} inert={covered} data-thread={open.key}
      className={`flex h-full min-h-0 flex-col bg-(--color-bg) ${phone ? '' : 'relative border-l border-(--color-border)'}`}>
      {!phone && <ResizeHandle panel={PANELS.thread} className="-left-1" />}
      {/* a phone's sheet: ← at its left (Back, as the phone's), below the notch */}
      <header className={`shrink-0 border-b border-(--color-border) bg-(--color-surface) pb-2.5 ${phone ? 'flex items-center gap-1 pt-[calc(var(--safe-top)+8px)] pr-4 pl-1' : 'px-4 pt-2'}`}>
        {phone ? <>
          <CloseButton id="btn-thread-close" size={44} icon={icon(<path d="M19 12H5m7 7-7-7 7-7" />, 20)} aria-label="Back to the chat" onClick={closeThread} />
          <div className="min-w-0 flex-1">{head}</div>
        </> : head}
      </header>
      <ThreadsOf value={desk}>
        <div ref={body} id="thread-log" className="chat-log" onScroll={(e) => {
          const el = e.currentTarget;
          if (el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_END_PX) end.current = true;
          else if (el.scrollTop < top.current) end.current = false;
          top.current = el.scrollTop;
        }}>
          {list.length || sent.length ? list.map((it, i) => {
            const j = at.get(it);
            const c = j === undefined ? undefined : cut.get(j);
            return (
              <div key={i} data-thread-item={i} className="flex flex-col gap-2.5 rounded-xl outline-offset-4 data-at:outline-2 data-at:outline-(--color-accent)"
                data-at={i === open.at || undefined}>
                {isSeveral(it) ? <ElsewhereRef item={it} today={today} phone={phone} />
                  // an interrupt's own line where the item over it here says so
                  : <ChatItem item={it} desk today={today} cut={c === 'mark' && list[i - 1] !== t.items[j! - 1] ? undefined : c} />}
              </div>
            );
          }) : <Text className="chat-empty" m="auto" fz={13} c="dimmed">{`Nothing about ${name} in this chat yet.`}</Text>}
          {sent.map((e) => <Outgoing key={e.id} entry={e} today={today} act={undelivered(desk)} />)}
        </div>
      </ThreadsOf>
      {running && pane.agent!.status === 'blocked' && <AnswerInChat paneId={pane.paneId} close={phone ? toChat : undefined} />}
      {running ? (
        <ThreadComposer key={open.key} desk={desk} label={orchestratorLabel(o)} name={name} paneId={pane.paneId} locked={!!o?.headless?.pending}
          quote={agentQuote({ name, purpose: purpose ?? null, paneId: pane.paneId, status: shownStatus(pane, store.seenDone) || 'unknown' })}
          sent={() => { end.current = true; if (body.current) body.current.scrollTop = body.current.scrollHeight; }} />
      ) : <Text className="shrink-0 border-t border-(--color-border) px-4 pt-2.5 pb-[calc(var(--safe-bottom)+10px)]" fz={12} c="dimmed" data-thread-note="">
        Its worker has ended: write about it in the Desk&apos;s chat.</Text>}
    </aside>
  );
}

/** A phone's sheet closing onto the chat under it, for what it takes the user to there (a post about several workers, a
 *  blocked worker's card): the drawer of Desks it was opened from, which that Back shows again, goes too. */
function toChat(): void {
  addEventListener('popstate', () => closeDeskDrawer(false), { once: true });
  closeThread();
}

// a post about several workers: in full in the Desk's chat
const isSeveral = (it: TimelineItem): boolean => it.kind === 'assistant' && splitThread(it.text).names.length > 1;

/** In a thread, a post about several workers (its tag names them): a line pointing at it in the Desk's chat, where it is in
 *  full, its words cut short; a click brings it into view there (a phone's sheet closing over it). */
function ElsewhereRef({ item, today, phone }: { item: TimelineItem; today: number; phone: boolean }) {
  const { names, summary, body } = splitThread((item as { text: string }).text);
  const words = body.trim() ? body : summary; // as its message in the chat quotes itself; none: a tag alone, its names
  const excerpt = (words.trim() && parseQuote(quoteLine('you', words))?.excerpt) || names.join(', ');
  const time = item.ts !== null ? dueLabel(item.ts, today).text.replace(/^today /, '') : '';
  return (
    // a tag alone has no words to find it by in the chat: a line, no button
    <UnstyledButton component={words.trim() ? 'button' : 'div'} className={`chat-item self-stretch rounded-lg bg-(--color-surface) px-2.5 py-1.5 text-left enabled:hover:bg-(--color-surface-2) ${words.trim() ? '' : 'cursor-default'}`}
      data-thread-ref="" onClick={words.trim() ? () => {
        if (!showInDeskChat(words)) showToast('Not in this chat', "That post isn't in the part of the Desk's chat shown.");
        else if (phone) toChat();
      } : undefined}>
      <Text fz={11} fw={700} c="dimmed" tt="uppercase" lts="0.04em">{`↗ In the Desk chat${time ? ` · ${time}` : ''} · ${names.join(', ')}`}</Text>
      <Text fz={13} lh={1.4} lineClamp={2} className="wrap-anywhere">{excerpt}</Text>
    </UnstyledButton>
  );
}

/** A blocked worker's thread, over its composer: what it waits on is answered in the Desk's chat, its card there (never a
 *  second one here: what was given and who sends it would be two), so a line that takes the chat to it (nav.ts's answerAgent:
 *  the card opened, at the chat's top and marked). On a phone the sheet goes first, as the card is in the chat under it
 *  (`close`: called only when the card is on show; without one, the agent's drawer takes the sheet's place). */
function AnswerInChat({ paneId, close }: { paneId: string; close?: () => void }) {
  return (
    <div className="flex shrink-0 items-center gap-2 border-t border-(--color-border) bg-(--color-blocked)/8 px-4 py-2" data-thread-asks="">
      <Text fz={13} fw={600} c="blocked" className="min-w-0 flex-1" truncate>Waiting on you</Text>
      <Button size="compact-sm" color="blocked" className="shrink-0" data-action="thread-answer" onClick={() => answerAgent(paneId, close)}>Answer in the chat</Button>
    </div>
  );
}
