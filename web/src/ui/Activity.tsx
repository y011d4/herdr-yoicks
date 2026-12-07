/**
 * ui/Activity.tsx — a Desk's Recent activity (activity.ts, over the bridge's log of it): newest first, by day, one line an
 * event (its time, an icon in a status's color, its words, its PR's link), a line where the user last looked ("new since
 * you looked", the bridge's mark, one for every device). A row the Desk's chat on show has a post for (transcript.ts's
 * activityPost) takes the chat there and marks it (ChatLog.tsx's showTodoSource, as a to-do item's Show in chat); a
 * worker's name opens its thread (nav.ts's openWorker), a PR's link the PR. On a PC it is the right pane's default
 * (ActivityPane: ui/Thread.tsx's ThreadPane draws it where no thread is open, in the thread's column, of the thread's width
 * and handle), which folds to a strip at the window's edge (ActivityStrip; FOLD_QUERY); on a phone a tab of the drawer of
 * Desks (ui/DeskPanel.tsx). The user has looked at it once it has been in view, the window focused, for SEEN_AFTER
 * (useLook: POST …/activity/seen); the line stays where it was while they look, and moves the next time they come to it.
 */
import { ActionIcon, Anchor, Group, Text, UnstyledButton } from '@mantine/core';
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { activityLook, activityParts, clock, newSince, readActivity, readOlder, SEEN_AFTER, setFolded, type ActivityIcon, type useActivity } from '../activity.ts';
import { apiPost } from '../api.ts';
import { openWorker } from '../nav.ts';
import { closeThread, deskThreads, deskTopics, store, subscribe, threadKey } from '../store.ts';
import { linkLabel } from '../todos.ts';
import { activityPost } from '../transcript.ts';
import type { ActivityEvent } from '../types.ts';
import { showTodoSource, TopicChip } from './ChatLog.tsx';
import { icon, orchestratorLabel, ROW_CLASS, ROW_TARGET } from './Dashboard.tsx';
import { PANELS, ResizeHandle } from './Resize.tsx';

type Activity = ReturnType<typeof useActivity>;
/** Where the user last looked: an event's id (0: never) and when (ms). */
export interface Look { id: number; at: number | null }

// the mock's icons (lucide's shapes, 24×24), each one path: a circle of (x, y, r) as two arcs, a rounded square
const C = (x: number, y: number, r: number): string => `M${x - r} ${y}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0`;
const RING = C(12, 12, 9);
const SQUARE = 'M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z';
const ICONS: Record<ActivityIcon | 'fold' | 'unfold' | 'back', string> = {
  pr: `${C(18, 18, 3)}${C(6, 6, 3)}M13 6h3a2 2 0 0 1 2 2v7M6 9v12`,
  merged: `${C(18, 18, 3)}${C(6, 6, 3)}M6 21V9a9 9 0 0 0 9 9`,
  deploy: 'M4.5 16.5c-1.5 1.26-2 5-2 5s3.74-.5 5-2c.71-.84.7-2.13-.09-2.91a2.18 2.18 0 0 0-2.91-.09zM12 15l-3-3a22 22 0 0 1 2-3.95A12.88 12.88 0 0 1 22 2c0 2.72-.78 7.5-6 11a22.35 22.35 0 0 1-4 2zM9 12H4s.55-3.03 2-4c1.62-1.08 5 0 5 0M12 15v5s3.03-.55 4-2c1.08-1.62 0-5 0-5',
  done: `${RING}M8.5 12l2.5 2.5 4.5-5`,
  blocked: `${RING}M12 7.5v5M12 16.5h.01`,
  started: `${RING}M10 8.5l5.5 3.5-5.5 3.5z`,
  ended: `${RING}M9 9h6v6H9z`,
  clock: `${RING}M12 7v5l3 2`,
  todo: 'M11 12H3M16 6H3M16 18H3M18 9v6M21 12h-6',
  ticked: 'M9 11l3 3L22 4M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11',
  dismissed: `${SQUARE}M15 9l-6 6M9 9l6 6`,
  snoozed: 'M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z',
  asked: `${RING}M9.1 9a3 3 0 0 1 5.8 1c0 2-3 3-3 3M12 17h.01`,
  answered: 'M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2zM8.5 10l2 2 4-4',
  fold: `${SQUARE}M15 3v18M8 9l3 3-3 3`,
  unfold: `${SQUARE}M15 3v18M10 15l-3-3 3-3`,
  back: 'M19 12H5m7 7-7-7 7-7',
};
const svg = (name: keyof typeof ICONS, size: number): ReactNode => icon(<path d={ICONS[name]} />, size);
const COLOR = { done: 'var(--color-done)', blocked: 'var(--color-blocked)', idle: 'var(--color-idle)', accent: 'var(--color-accent)', dim: 'var(--color-text-dim)' };

// whether the user may be looking: the page shown and the window focused
const subscribeFocus = (fn: () => void): (() => void) => {
  addEventListener('focus', fn);
  addEventListener('blur', fn);
  document.addEventListener('visibilitychange', fn);
  return () => { removeEventListener('focus', fn); removeEventListener('blur', fn); document.removeEventListener('visibilitychange', fn); };
};
const focused = (): boolean => !document.hidden && document.hasFocus();

/** Where Desk `desk`'s list (`act`) draws the line of the user's last look, while it is `shown`: where it was as they came
 *  to look, kept while they look (so what they are reading doesn't move), else the bridge's mark as it is. Once the list has
 *  been in view, the window focused, for SEEN_AFTER, its newest event is their last look (POST …/activity/seen). */
export function useLook(desk: string | null, act: Activity, shown: boolean): Look {
  const live: Look = { id: act.mark?.seen ?? 0, at: act.mark?.seenAt ?? null };
  const looking = useSyncExternalStore(subscribeFocus, focused) && shown && !!desk;
  const look = useRef<{ desk: string | null; was: boolean; from: Look }>({ desk, was: false, from: live });
  // a look begins (or another Desk is on show): from where the last one left it
  if (looking && (!look.current.was || look.current.desk !== desk)) look.current = { desk, was: true, from: live };
  else look.current.was = looking;
  const newest = act.events[0]?.id ?? 0;
  useEffect(() => {
    if (!looking || !desk || newest <= live.id) return;
    const t = setTimeout(() => { apiPost(`/api/orchestrators/${encodeURIComponent(desk)}/activity/seen`, { id: newest }).catch(() => {}); }, SEEN_AFTER);
    return () => clearTimeout(t);
  }, [looking, desk, newest, live.id]);
  return shown && look.current.desk === desk ? look.current.from : live;
}

const New = ({ n, short = false }: { n: string; short?: boolean }) => !!n && (
  <span className="shrink-0 rounded-full bg-(--color-accent)/16 px-2 py-px text-[11px] font-bold whitespace-nowrap text-(--color-accent)" data-activity-new={n}>
    {short ? n : `${n} new`}</span>
);

/** Folds a PC's right pane to its strip (a thread open in it closes). */
export const FoldButton = () => (
  <ActionIcon variant="default" size={22} className="shrink-0" data-action="activity-fold" aria-label="Hide the pane" title="Hide the pane (the chat takes its room)"
    onClick={() => { closeThread(); setFolded(true); }}>{svg('fold', 13)}</ActionIcon>
);

/** A thread's way back to Recent activity, in its head on a PC (`n`: what came since the user last looked). */
export const BackToActivity = ({ n }: { n: string }) => (
  <UnstyledButton id="btn-thread-close" className="-ml-1 flex shrink-0 items-center gap-1 rounded-md py-0.5 pr-1.5 pl-0.5 text-[12px] font-semibold text-(--color-accent) hover:bg-(--color-surface-2)"
    aria-label={n ? `Back to Recent activity, ${n} new` : 'Back to Recent activity'} title="Back to Recent activity (Esc)" onClick={closeThread}>
    {svg('back', 13)}Activity<New n={n} />
  </UnstyledButton>
);

/** A PC's right pane folded: a strip at the window's edge, which opens it again (`n`: what came since the user last looked). */
export const ActivityStrip = ({ n }: { n: string }) => (
  <aside id="activity-pane" data-folded="" aria-label="Recent activity" className="h-full">
    <UnstyledButton className="flex h-full w-full flex-col items-center gap-2.5 border-l border-(--color-border) bg-(--color-surface) pt-3 text-(--color-text-dim) hover:bg-(--color-surface-2) hover:text-(--color-text)"
      data-action="activity-unfold" aria-label={n ? `Show Recent activity, ${n} new` : 'Show Recent activity'} title="Show Recent activity" onClick={() => setFolded(false)}>
      {svg('unfold', 16)}<New n={n} short />
      <span className="text-[12px] font-semibold tracking-[0.04em] [writing-mode:vertical-rl]">Recent activity</span>
    </UnstyledButton>
  </aside>
);

/** A PC's right pane on Recent activity: its head (the Desk, how many came since the user last looked, ⇥ to fold it), the
 *  list, the thread's handle on its left edge (one width for both). `covered`: an overlay is over it. */
export function ActivityPane({ desk, act, from, covered }: { desk: string; act: Activity; from: Look; covered: boolean }) {
  const o = useSyncExternalStore(subscribe, () => store.appState?.orchestrators.find((x) => x.name === desk));
  return (
    <aside id="activity-pane" aria-label="Recent activity" inert={covered} className="relative flex h-full min-h-0 flex-col border-l border-(--color-border) bg-(--color-bg)">
      <ResizeHandle panel={PANELS.activity} className="-left-1" />
      <header className="shrink-0 border-b border-(--color-border) bg-(--color-surface) px-4 pt-2 pb-2.5">
        <Group gap={8} wrap="nowrap">
          <Text fz={11} c="dimmed" truncate className="min-w-0 flex-1">{`Activity · ${orchestratorLabel(o)}`}</Text>
          <FoldButton />
        </Group>
        <Group gap={8} wrap="nowrap" mt={2}>
          <Text fw={700} fz={17} truncate>Recent activity</Text>
          <New n={newSince(act, from.id)} />
        </Group>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain pb-4">
        <ActivityList key={desk} desk={desk} act={act} from={from} />
      </div>
    </aside>
  );
}

const dayOf = (t: number): number => new Date(t).setHours(0, 0, 0, 0);
const dateLabel = (t: number): string => new Date(t).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });

/** Desk `desk`'s events (`act`), by day, the line at `from`. `close`: a phone's drawer of Desks it is in, which a jump to
 *  the chat closes first (its rows then wrap to two lines, the link under them). */
export function ActivityList({ desk, act, from, close }: { desk: string; act: Activity; from: Look; close?: (focus?: boolean) => void }) {
  const threads = useSyncExternalStore(subscribe, deskThreads);
  const items = threads?.desk === desk ? threads.items : null; // its chat on show, where its rows take it
  // a row's topic in that chat: its event's (a report's topic line), else, for an event without one (an older
  // bridge's), its worker's (its latest one)
  const topics = useSyncExternalStore(subscribe, deskTopics);
  const topicOf = ({ topic, agent }: ActivityEvent): string | undefined => (topics?.desk !== desk ? undefined
    : topic ? topics.list.find((x) => x.slug === topic)?.slug : agent ? topics.list.find((x) => x.workers.includes(agent))?.slug : undefined);
  const [picked, setPicked] = useState<number | null>(null);
  const [older, setOlder] = useState(false);
  const today = dayOf(Date.now());
  const yesterday = dayOf(new Date(today).setDate(new Date(today).getDate() - 1)); // a calendar day back (a DST day isn't 24 h)
  if (act.failed) {
    return (
      <Text fz={13} c="dimmed" px={16} py={12} data-activity-failed="">{"Couldn't read it. "}
        <Anchor component="button" type="button" fz={13} onClick={() => void readActivity(desk)}>Try again</Anchor></Text>
    );
  }
  if (!act.events.length) return <Text fz={13} c="dimmed" px={16} py={12}>Nothing has happened on this Desk yet.</Text>;
  const rows: ReactNode[] = [];
  let day = Infinity;
  let line = !from.id || act.events[0].id <= from.id; // drawn already (nothing new, or no look yet: no line)
  for (const ev of act.events) {
    // in their order (by id), never back to a later day: a schedule's quiet runs move their `at` in place
    const d = Math.min(dayOf(ev.at), day);
    if (d !== day) {
      day = d;
      const named = d === today ? 'Today' : d === yesterday ? 'Yesterday' : '';
      rows.push(
        <div key={`d${d}`} className={`z-1 flex items-baseline gap-1.5 px-4 pt-3 pb-1 text-[11px] text-(--color-text-dim) ${close ? 'bg-(--color-surface)' : 'sticky top-0 bg-(--color-bg)'}`} data-activity-day="">
          {named && <span className="font-bold tracking-[0.06em] uppercase">{named}</span>}<span className={named ? '' : 'font-bold'}>{named ? `· ${dateLabel(d)}` : dateLabel(d)}</span>
        </div>,
      );
    }
    if (!line && ev.id <= from.id) {
      line = true;
      rows.push(
        <div key="seen" role="separator" className="my-1.5 mr-3 ml-4 flex items-center gap-2 text-[11px] font-bold text-(--color-accent) before:h-px before:w-2 before:bg-(--color-accent) after:h-px after:flex-1 after:bg-(--color-accent)"
          title="What is above came since you last looked at this list" data-activity-seen="">
          {from.at ? `new since you looked · ${clock(from.at)}` : 'new since you looked'}
        </div>,
      );
    }
    const post = items && activityPost(items, ev);
    rows.push(<Row key={ev.id} ev={ev} jump={post ? () => { setPicked(ev.id); showTodoSource(desk, post, close); } : undefined} picked={picked === ev.id} phone={!!close} desk={desk} topic={close ? undefined : topicOf(ev)}
      // a worker's name: the thread its post here is in (a name used again since: the earlier one's), else its latest
      worker={(name) => openWorker(name, desk, post ? threadKey(desk, name, post.post) : null)} />);
  }
  return (
    <div role="list" aria-label="Recent activity" className="text-[13px]">
      {rows}
      {act.more && (
        <UnstyledButton className="mx-auto mt-3 block text-[12px] text-(--color-text-dim) hover:text-(--color-text) hover:underline disabled:opacity-60" data-action="activity-older" disabled={older}
          onClick={() => { setOlder(true); void readOlder(desk).finally(() => setOlder(false)); }}>Earlier ›</UnstyledButton>
      )}
    </div>
  );
}

/** One event: its time, icon and words, its link; `jump` (where the chat on show has its post) takes the chat there. */
function Row({ ev, jump, worker, picked, phone, desk, topic }:
  { ev: ActivityEvent; jump?: () => void; worker: (name: string) => void; picked: boolean; phone: boolean; desk: string; topic?: string }) {
  const parts = activityParts(ev);
  const [glyph, color] = activityLook(ev);
  const words = parts.map((p) => p.text).join('');
  const link = ev.url && linkLabel(ev.url);
  const anchor = link ? (
    <Anchor href={ev.url!} target="_blank" rel="noopener noreferrer" fz={12} underline="never" data-activity-link="" title={ev.url!}
      className={`truncate rounded-md px-1.5 py-0.5 hover:bg-(--color-accent)/14 ${phone ? 'col-start-3 -ml-1.5 max-w-full justify-self-start' : 'max-w-40'}`}
      onClick={(e) => e.stopPropagation()}>{`${link} ↗`}</Anchor>
  ) : null;
  return (
    <div role="listitem" data-activity={ev.id} data-kind={ev.kind} data-picked={picked || undefined}
      {...(jump ? { ...ROW_TARGET, onClick: jump, 'aria-label': `${clock(ev.at)} ${words}: show it in the chat` } : {})}
      title={`${clock(ev.at)} ${words}${jump ? ' (show it in the chat)' : ''}`}
      className={`group/act relative grid gap-x-2 pr-3 pl-4 ${phone ? 'min-h-10 grid-cols-[40px_16px_minmax(0,1fr)] items-start py-[7px] text-[14px]' : 'min-h-[30px] grid-cols-[38px_16px_minmax(0,1fr)_auto] items-center'}
        ${jump ? ROW_CLASS : 'cursor-default'} data-picked:bg-(--color-surface-2) data-picked:before:absolute data-picked:before:inset-y-1 data-picked:before:left-0 data-picked:before:w-[3px] data-picked:before:rounded-r data-picked:before:bg-(--color-accent)`}>
      <span className={`text-[11px] whitespace-nowrap text-(--color-text-dim) tabular-nums ${phone ? 'leading-[21px]' : ''}`}>{clock(ev.at)}</span>
      <span className={`grid place-items-center ${phone ? 'h-[21px]' : ''}`} style={{ color: COLOR[color] }}>{svg(glyph, 14)}</span>
      <span className={`min-w-0 ${phone ? 'line-clamp-2 leading-[1.45]' : 'truncate'} ${ev.kind === 'schedule_quiet' ? 'text-(--color-text-dim)' : ''}`}>
        {parts.map((p, i) => (p.worker
          ? <UnstyledButton key={i} className="font-[650] underline-offset-2 hover:underline" fz="inherit" data-agent={p.text}
              onClick={(e) => { e.stopPropagation(); worker(p.text); }}>{p.text}</UnstyledButton>
          : <span key={i} className={p.strong ? 'font-[650]' : p.dim ? 'text-(--color-text-dim)' : undefined}>{p.text}</span>))}
      </span>
      {topic ? (
        <span className="flex min-w-0 items-center justify-end gap-1.5">
          {/* its topic, on hover (a PC's): filters the chat to it */}
          <span className="hidden max-w-40 group-hover/act:inline-flex group-focus-within/act:inline-flex" onClick={(e) => e.stopPropagation()}><TopicChip desk={desk} slug={topic} /></span>
          {anchor}
        </span>
      ) : anchor ?? (!phone && <span />)}
    </div>
  );
}
