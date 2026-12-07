/**
 * ui/Topics.tsx — a running Desk's chat by topic (store.ts's deskTopics, over transcript.ts's topicItems): the bar over the
 * chat while it is filtered to one (TopicBar: the topic, its workers, how many of the chat's items it shows, Show all;
 * Escape too), and the list of its topics to pick one from: on a PC the topbar's Topics ▾ (TopicsMenu), on a phone a sheet
 * from the bottom (TopicSheet: ⋮'s Topics…, or the bar's topic). A post's own topic is a chip on top of it
 * (ChatLog.tsx's TopicChip). What the Desk's composer sends while filtered goes under that topic (Pane.tsx's Composer).
 * The list is by last update, newest first, a dot on each topic updated since the user last looked (useNews, over the
 * Desk's activity log: activity.ts), and on Topics ▾ while one is; closing the list is that look (markSeen), so the dots
 * stay while it is open.
 */
import { Button, Indicator, Menu, Text, UnstyledButton } from '@mantine/core';
import { useCallback, useEffect, useMemo, useSyncExternalStore, type ReactNode } from 'react';
import { markSeen, topicNews, useActivity } from '../activity.ts';
import { openAgentNamed, paneNamed } from '../nav.ts';
import { isOverlay } from '../routes.ts';
import { deskTopics, emit, setTopic, store, subscribe, type TopicInfo } from '../store.ts';
import { useWide } from '../theme.ts';
import { dueLabel } from '../todos.ts';
import { RowSheet } from './RowTouch.tsx';
import { useSheetEscape } from './sheet.ts';
import { StatusDot } from './Status.tsx';

const useTopics = (desk: string) => { const t = useSyncExternalStore(subscribe, deskTopics); return t?.desk === desk ? t : null; };
const useShown = (desk: string): string => useSyncExternalStore(subscribe, () => (store.topic?.desk === desk ? store.topic.slug : ''));
const status = (name: string): string => paneNamed(name)?.agent?.status ?? 'stopped';
const time = (ts: number | null): string => (ts === null ? '' : dueLabel(ts, Date.now()).text.replace(/^today /, ''));
const Slug = ({ slug }: { slug: string }) => <span className="min-w-0 truncate font-semibold" title={slug}><span className="text-(--color-accent)" aria-hidden="true"># </span>{slug}</span>;
const Dots = ({ x }: { x: TopicInfo }) => <span className="inline-flex shrink-0 gap-1">{x.workers.map((w) => <StatusDot key={w} status={status(w)} />)}</span>;
/** A topic updated since the user last looked: a dot (its slot kept, so the rows line up). */
export const NewDot = ({ on }: { on: boolean }) => (
  <span className="inline-flex w-2 shrink-0">{on && <span className="size-2 rounded-full bg-(--color-accent)" role="img" aria-label="Updated since you last looked" title="Updated since you last looked" data-topic-new="" />}</span>
);

/** Desk `desk`'s topics by their last update, newest first: their newest event in its activity log (activity.ts) or their
 *  latest item in its chat, whichever is later (`last`); `fresh` when that event came after the user's last look (none
 *  before a first one). */
function useNews(desk: string): (TopicInfo & { fresh: boolean })[] {
  const t = useTopics(desk);
  const { events, seen } = useActivity(desk);
  return useMemo(() => {
    const list = t?.list ?? [];
    const news = topicNews(events, list);
    return list.map((x) => {
      const ev = news.get(x.slug);
      return { ...x, last: Math.max(ev?.at ?? 0, x.last ?? 0) || null, fresh: !!seen && !!ev && ev.id > seen };
    }).sort((a, b) => (b.last ?? 0) - (a.last ?? 0)); // stable: those without a time keep the chat's order
  }, [t, events, seen]);
}

// a phone's list, open (TopicSheet)
let listShown = false;
/** Opens (or closes) a phone's list of topics. */
export const showTopicList = (on: boolean): void => { listShown = on; emit(); };

/** Over Desk `desk`'s chat while it is filtered to a topic: "Showing # topic", its workers (each opening the agent
 *  itself: its drawer, on a PC herdr), how many of the chat's items it shows, and Show all (× on a phone, where the topic
 *  opens the list). */
export function TopicBar({ desk }: { desk: string }) {
  const slug = useShown(desk);
  const t = useTopics(desk);
  const wide = useWide();
  // Escape shows the whole chat again: the top sheet's (Settings opened after it closes first), never one
  // typed in a field (the composer, a card's Type something), nor under a drawer
  const all = useCallback(() => {
    const at = document.activeElement;
    if (isOverlay(location.hash) || (at instanceof HTMLElement && (at.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(at.tagName)))) return;
    setTopic(desk, null);
  }, [desk]);
  useSheetEscape(slug ? all : null);
  if (!slug || !t) return null;
  const x = t.list.find((i) => i.slug === slug);
  const shown = t.items.filter((it) => t.of.get(it)!.includes(slug) || t.pending.includes(it)).length;
  const topic = wide ? <Slug slug={slug} /> : (
    <UnstyledButton className="inline-flex min-w-0 max-w-full items-center gap-1 rounded-md px-1.5 py-0.5 hover:bg-(--color-surface-2)" fz={13} aria-label={`Topic ${slug}: pick another`} onClick={() => showTopicList(true)}>
      <Slug slug={slug} />▾</UnstyledButton>
  );
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-x-2.5 gap-y-1 border-b border-(--color-accent)/35 bg-(--color-accent)/9 px-3.5 py-1.5 text-[13px] lg:flex-nowrap lg:px-(--wide-gutter)"
      role="status" data-topic-bar={slug}>
      <span className="text-(--color-text-dim)">Showing</span>
      {topic}
      <span className="order-last flex min-w-0 basis-full items-center gap-2.5 overflow-hidden text-[12.5px] text-(--color-text-dim) lg:order-none lg:basis-auto">
        {x?.workers.map((w) => (
          <UnstyledButton key={w} className="inline-flex min-w-0 items-center gap-1.5 whitespace-nowrap underline-offset-2 hover:text-(--color-text) hover:underline" fz="inherit"
            title={w} data-agent={w} onClick={() => openAgentNamed(w)}><StatusDot status={status(w)} /><span className="truncate">{w}</span></UnstyledButton>
        ))}
      </span>
      <span className="ml-auto text-[12px] whitespace-nowrap text-(--color-text-dim) tabular-nums">{`${shown} of ${t.items.length}`}</span>
      <Button variant="default" size="compact-sm" fz={12.5} className="shrink-0" data-action="topic-clear" title="Show the whole chat (Esc)" aria-label="Show all"
        onClick={() => setTopic(desk, null)}>{wide ? 'Show all ×' : '×'}</Button>
    </div>
  );
}

/** A PC's topbar: Desk `desk`'s topics, last updated first, each with its workers' dots, last time and latest summary; a pick
 *  filters the chat to it. None while its chat has none. */
export function TopicsMenu({ desk }: { desk: string }) {
  const t = useTopics(desk);
  const slug = useShown(desk);
  const list = useNews(desk);
  if (!t || !list.length) return null;
  const fresh = list.some((x) => x.fresh);
  return (
    <Indicator inline color="accent" size={7} offset={3} disabled={!fresh}>
      <Menu position="bottom-end" width={380} radius="md" classNames={{ itemLabel: 'min-w-0' }} onClose={() => markSeen(desk)}>
        <Menu.Target>
          <Button variant="default" size="compact-xs" radius="xl" fz={12} fw={600} c="dimmed" className="bg-transparent hover:bg-(--color-surface-2)"
            data-action="topics" title={fresh ? 'Show only one topic (some were updated since you last looked)' : 'Show only one topic'}>Topics ▾</Button>
        </Menu.Target>
        <Menu.Dropdown data-topics="">
          <Menu.Label>Topics</Menu.Label>
          {list.map((x) => (
            <Menu.Item key={x.slug} data-pick={x.slug} bg={x.slug === slug ? 'dark.5' : undefined} onClick={() => setTopic(desk, x.slug)}
              leftSection={<NewDot on={x.fresh} />} rightSection={<Text span fz={11} c="dimmed">{time(x.last)}</Text>}>
              <span className="flex items-center gap-2.5"><Slug slug={x.slug} /><Dots x={x} /></span>
              {x.summary && <Text fz={12.5} c="dimmed" lineClamp={2} className="wrap-anywhere" title={x.summary}>{x.summary}</Text>}
            </Menu.Item>
          ))}
          <Menu.Divider />
          {slug && <Menu.Item data-pick="" onClick={() => setTopic(desk, null)} rightSection={<Text span fz={11} c="dimmed">Esc</Text>}>Show everything</Menu.Item>}
          <Menu.Item disabled rightSection={<Text span fz={11} c="dimmed">{`${t.none} ${t.none === 1 ? 'item' : 'items'}`}</Text>}>Not in a topic</Menu.Item>
        </Menu.Dropdown>
      </Menu>
    </Indicator>
  );
}

/** A phone's list of Desk `desk`'s topics (showTopicList), a sheet from the bottom, last updated first: a pick filters the
 *  chat to it. */
export function TopicSheet({ desk }: { desk: string }) {
  const open = useSyncExternalStore(subscribe, () => listShown);
  useEffect(() => () => { listShown = false; }, []); // gone with its Desk: not open again on the next one
  const t = useTopics(desk);
  const slug = useShown(desk);
  const list = useNews(desk);
  useEffect(() => { if (open) return () => markSeen(desk); }, [open, desk]); // closed: looked at
  if (!open || !t) return null;
  const rows = list.map((x) => ({ action: `topic-${x.slug}`, label: `# ${x.slug}`, sub: x.summary || undefined,
    icon: <><NewDot on={x.fresh} /><Dots x={x} /></> as ReactNode, run: () => setTopic(desk, x.slug) }));
  const all = slug ? [{ action: 'show-all', label: 'Show everything', run: () => setTopic(desk, null) }] : [];
  return (
    <RowSheet title="Topics" note={t.list.length ? `${t.none} ${t.none === 1 ? 'item is' : 'items are'} in no topic.` : 'No topics yet: the Desk tags its posts with them.'}
      label="Topics" hook={{ 'data-topic-sheet': '' }} groups={[rows, all].filter((g) => g.length)} close={() => showTopicList(false)} />
  );
}

/** Whether a topic of Desk `desk`'s was updated since the user last looked (a phone's ⋮ marks its Topics… then). */
export const useTopicsFresh = (desk: string): boolean => useNews(desk).some((x) => x.fresh);
