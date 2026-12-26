/**
 * topics/Topics.tsx — a running Desk's chat by topic (store.ts's deskTopics): the bar over the chat while it is filtered
 * to one (TopicBar), and the list to pick one from: a PC's right pane (TopicsPane), or the topbar's Topics ▾ while that is
 * folded (TopicsMenu); a phone's sheet (TopicSheet), from its topbar's Topics (TopicsButton). The list is newest update
 * first, a topic's branches tied to it by a bar (TopicRow; the family where its newest is), the time of each topic updated
 * since the user last looked in a pill (When; useNews, over activity.ts). A topic's view has its branches' posts too, so
 * no link to them; a branch's has one back under the bar (BranchedFrom).
 * A topic's color, by its slug (shared/topic-colors.ts), is a small square before its name wherever it shows (TopicMark).
 * Closing a list is that look (markSeen), so the pills stay while it is open; the pane is never closed: the topics on show
 * there are looked at on this device (lookAt), and its head's "n updated" is the look at all of them.
 */
import { ActionIcon, Box, Button, Indicator, Menu, Text, UnstyledButton } from '@mantine/core';
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import { flushSync } from 'react-dom';
import { openAgentNamed, paneNamed } from '../app/nav.ts';
import { isOverlay } from '../app/routes.ts';
import { historySheet, useSheetEscape } from '../app/sheet.ts';
import { PANELS, ResizeHandle } from '../shared/Resize.tsx';
import { RowSheet } from '../shared/RowTouch.tsx';
import { icon } from '../shared/rows.tsx';
import { StatusDot } from '../shared/Status.tsx';
import { stored } from '../shared/storage.ts';
import { deskNamed, deskTopics, emit, olderPosts, setTopic, store, type TopicInfo, useStore } from '../shared/store.ts';
import { topicColor } from '../shared/topic-colors.ts';
import { useWide } from '../theme.ts';
import { dueLabel } from '../todos/todos.ts';
import { topicFamily } from '../transcript/topics.ts';
import { markSeen, topicNews, useActivity } from './activity.ts';

const useTopics = (desk: string) => {
  const t = useStore(deskTopics);
  return t?.desk === desk ? t : null;
};
const useShown = (desk: string): string => useStore(() => (store.topic?.desk === desk ? store.topic.slug : ''));
const status = (name: string): string => paneNamed(name)?.agent?.status ?? 'stopped';
const time = (ts: number | null): string => (ts === null ? '' : dueLabel(ts, Date.now()).text.replace(/^today /, ''));
/** Topic `slug`'s mark, a small square of its color before its name, never in its place (two topics shown together share
 *  one only past ten). Square, and alone before a name: a round dot is an agent's status, and comes after one. */
export function TopicMark({ slug }: { slug: string }) {
  const c = topicColor(slug);
  return (
    <Box
      component="span"
      bg={c}
      className="inline-block size-2 shrink-0 rounded-[2px]"
      aria-hidden="true"
      data-topic-mark={c}
    />
  );
}
/** Topic `slug`'s mark and name, cut short where there is no room. */
export const Slug = ({ slug }: { slug: string }) => (
  <span className="inline-flex min-w-0 items-center gap-1.5 font-semibold in-data-under:font-normal" title={slug}>
    <TopicMark slug={slug} />
    <span className="min-w-0 truncate">
      <span className="text-(--color-accent)" aria-hidden="true">
        {'# '}
      </span>
      {slug}
    </span>
  </span>
);
const PILL = 'shrink-0 rounded-full bg-(--color-accent)/16 px-2 py-px text-[11px] font-bold whitespace-nowrap';
// lighter than the count's: AA on a menu and a picked row too (theme.test.ts)
const NEW = 'leading-4 tabular-nums text-[color-mix(in_srgb,var(--color-accent)_60%,var(--color-text))]';
/** When topic `x` was last updated: in a pill if that is since the user last looked (no dot: working's is of that blue). */
const When = ({ x }: { x: News }) =>
  x.fresh ? (
    <span className={`${PILL} ${NEW}`} title="Updated since you last looked" data-topic-new="">
      {time(x.last)}
      <span className="sr-only">, updated since you last looked</span>
    </span>
  ) : (
    <Text span fz={11} c="dimmed" className="shrink-0 tabular-nums">
      {time(x.last)}
    </Text>
  );

/** Topic `x` in a list (the pane's, the menu's, the sheet's), its row's whole content: name, last time (When), the status of
 *  each worker still there (a dot's slot kept with none, so the times line up), latest summary, brighter on news or picked
 *  (`on`), workers by name (`names`: of several, each with its dot). A branch is indented and its name lighter, and a bar
 *  of its parent's color runs from the parent's mark down past its branches: each row draws its part to its edges, so
 *  nothing may come between two rows. */
function TopicRow({ x, on, names }: { x: News; on: boolean; names?: boolean }) {
  return (
    <span
      className="relative flex flex-col justify-center py-2 whitespace-normal in-data-topic-sheet:min-h-12 data-under:pl-6"
      data-under={x.parent}
    >
      {(x.parent || x.branched) && (
        <Box
          component="span"
          bg={topicColor(x.parent ?? x.slug)}
          className={`absolute bottom-0 left-[3px] w-0.5 ${x.parent ? 'top-0' : 'top-6.5'}`}
          role={x.parent && 'img'}
          aria-label={x.parent && `Branch of ${x.parent}`}
          data-topic-tie=""
        />
      )}
      <span className="flex items-center gap-1.5 leading-5">
        <Slug slug={x.slug} />
        <span className="ml-auto" />
        <When x={x} />
        <span className="flex min-w-2 shrink-0 justify-end gap-1">
          {x.workers
            .filter((w) => status(w) !== 'stopped')
            .map((w) => (
              <span key={w} className="inline-flex">
                <StatusDot status={status(w)} />
                <span className="sr-only">{`, ${x.workers.length > 1 ? `${w} ` : ''}${status(w)}`}</span>
              </span>
            ))}
        </span>
      </span>
      {x.summary && (
        <Text
          fz={13}
          lh={1.45}
          mt={2}
          ml={14}
          lineClamp={2}
          title={x.summary}
          className={`wrap-anywhere ${x.fresh || on ? '' : 'text-(--color-text-dim)'}`}
        >
          {x.summary}
        </Text>
      )}
      {names && !!x.workers.length && (
        <span className="mt-1 ml-3.5 flex min-w-0 gap-2.5 overflow-hidden text-[12px] text-(--color-text-dim)">
          {x.workers.map((w) => (
            <span key={w} className="inline-flex min-w-0 items-center gap-1.5 whitespace-nowrap" title={w}>
              <span className="truncate">{w}</span>
              {x.workers.length > 1 && <StatusDot status={status(w)} />}
            </span>
          ))}
        </span>
      )}
    </span>
  );
}

// the topics on show in a PC's pane (TopicsPane), by Desk: each looked at up to its newest event then, on this device (the
// Desk's own mark, activity.seen, is one for all its topics)
const STORAGE_LOOKED = 'herdr_topics_looked';
type Looked = Record<string, Record<string, number> | undefined>;
let looked: { raw: string | null; v: Looked } = { raw: null, v: {} };
const lookedNow = (): Looked => {
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(STORAGE_LOOKED);
  } catch {
    /* none */
  }
  if (raw !== looked.raw) looked = { raw, v: stored(STORAGE_LOOKED, {}) };
  return looked.v;
};

/** The user has looked at Desk `desk`'s topic `slug` up to its event `id`, on this device. */
function lookAt(desk: string, slug: string, id: number): void {
  const all = lookedNow();
  if (id <= (all[desk]?.[slug] ?? 0)) return;
  const seen = deskNamed(desk)?.activity?.seen ?? 0;
  // what the Desk's mark has passed needs none
  const mine = Object.fromEntries(Object.entries({ ...all[desk], [slug]: id }).filter(([, v]) => v > seen));
  try {
    localStorage.setItem(STORAGE_LOOKED, JSON.stringify({ ...all, [desk]: mine }));
  } catch {
    /* not kept */
  }
  emit();
}

/** Desk `desk`'s topics by their last update, newest first, but a topic's branches right after it, at the place of the
 *  newest of them all: their newest event in its activity log (activity.ts) or their
 *  latest item in its chat, whichever is later (`last`); `fresh` when that event (`news`, its id) came after the user's
 *  last look (none before a first one), the Desk's or, on this device, at that topic (lookAt); `branched`: in a family. */
type News = TopicInfo & { fresh: boolean; news: number; branched: boolean };
function useNews(desk: string): News[] {
  const t = useTopics(desk);
  const { events, seen } = useActivity(desk);
  const mine = useStore(() => lookedNow()[desk]);
  return useMemo(() => {
    const list = t?.list ?? [];
    const news = topicNews(events, list);
    const byTime = list
      .map((x) => {
        const ev = news.get(x.slug);
        return {
          ...x,
          last: Math.max(ev?.at ?? 0, x.last ?? 0) || null,
          news: ev?.id ?? 0,
          fresh: !!seen && !!ev && ev.id > Math.max(seen, mine?.[x.slug] ?? 0),
        };
      })
      .sort((a, b) => (b.last ?? 0) - (a.last ?? 0)); // stable: those without a time keep the chat's order
    const families = new Map<string, typeof byTime>();
    for (const x of byTime) {
      const top = x.parent ?? x.slug;
      const family = families.get(top) ?? [];
      if (x.parent) family.push(x);
      else family.unshift(x);
      families.set(top, family);
    }
    return [...families.values()].flatMap((f) => f.map((x) => ({ ...x, branched: f.length > 1 })));
  }, [t, events, seen, mine]);
}

/** Under the bar over Desk `desk`'s chat while it is filtered to a branch: the topic it branched from, with its latest
 *  summary and time (When); a tap shows that one, its branches with it. */
export function BranchedFrom({ desk }: { desk: string }) {
  const slug = useShown(desk);
  const list = useNews(desk);
  const parent = list.find((x) => x.slug === slug)?.parent;
  const x = list.find((i) => i.slug === parent);
  if (!x) return null;
  return (
    <nav className="shrink-0 border-b border-(--color-border) bg-(--color-surface) py-1" aria-label="Branched from">
      <UnstyledButton
        className="flex min-h-11 w-full flex-wrap items-center gap-x-2 px-3.5 py-1 text-(--color-text-dim) hover:bg-(--color-surface-2) lg:min-h-9 lg:flex-nowrap lg:px-(--wide-gutter)"
        fz={13}
        data-pick={x.slug}
        onClick={() => setTopic(desk, x.slug)}
      >
        <span className="w-3.5 shrink-0" aria-hidden>
          ↰
        </span>
        <span className="flex min-w-0 flex-1 items-center gap-2 text-(--color-text) lg:flex-initial">
          <Slug slug={x.slug} />
        </span>
        <span className="order-last min-w-0 basis-full truncate pl-5.5 text-[12.5px] lg:order-none lg:flex-1 lg:basis-0 lg:pl-0">
          {x.summary}
        </span>
        <When x={x} />
      </UnstyledButton>
    </nav>
  );
}

// a PC's pane folded to a strip (TopicsPane): this device's choice, open by default
const STORAGE_FOLDED = 'herdr_topics_folded';
let folded = (() => {
  try {
    return localStorage.getItem(STORAGE_FOLDED) === '1';
  } catch {
    return false;
  }
})();
const useFolded = (): boolean => useStore(() => folded);
/** Folds a PC's pane of topics to its strip (`on`), Topics ▾ back in the topbar, or opens it again. */
export function setTopicsFolded(on: boolean): void {
  folded = on;
  try {
    if (on) localStorage.setItem(STORAGE_FOLDED, '1');
    else localStorage.removeItem(STORAGE_FOLDED);
  } catch {
    /* this page's only */
  }
  emit();
}

/** A phone's list (TopicSheet), on a history entry of its own, so Back closes it and the Desk stays. */
export const topicList = historySheet('topicSheet');
const useListOpen = (desk: string): boolean => useSyncExternalStore(topicList.subscribe, topicList.get)?.name === desk;

/** Over Desk `desk`'s chat while it is filtered to a topic: the topic (on a phone it opens the list), how many branches
 *  are shown with it, its workers (each opening the agent itself), how many of the chat's items it shows, and Show all. */
export function TopicBar({ desk }: { desk: string }) {
  const slug = useShown(desk);
  const t = useTopics(desk);
  const wide = useWide();
  // Escape shows the whole chat again: the top sheet's (Settings opened after it closes first), never one
  // typed in a field (the composer, a card's Type something), nor under a drawer
  const all = useCallback(() => {
    const at = document.activeElement;
    if (
      isOverlay(location.hash) ||
      (at instanceof HTMLElement && (at.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(at.tagName)))
    )
      return;
    setTopic(desk, null);
  }, [desk]);
  useSheetEscape(slug ? all : null);
  const older = useStore(() => olderPosts(desk, slug)).length; // the posts the chat's items don't reach
  if (!slug || !t) return null;
  const x = t.list.find((i) => i.slug === slug);
  const family = topicFamily(slug, t.list);
  const branches = family.length - 1;
  const shown =
    older + t.items.filter((it) => t.of.get(it)!.some((s) => family.includes(s)) || t.pending.includes(it)).length;
  const topic = wide ? (
    <Slug slug={slug} />
  ) : (
    <UnstyledButton
      className="inline-flex min-w-0 max-w-full items-center gap-1 rounded-md px-1.5 py-0.5 hover:bg-(--color-surface-2)"
      fz={13}
      aria-label={`Topic ${slug}: pick another`}
      onClick={() => topicList.open(desk)}
    >
      <Slug slug={slug} />▾
    </UnstyledButton>
  );
  return (
    <div
      className="flex shrink-0 flex-wrap items-center gap-x-2.5 gap-y-1 border-b border-(--color-accent)/35 bg-(--color-accent)/9 px-3.5 py-1.5 text-[13px] lg:flex-nowrap lg:px-(--wide-gutter)"
      role="status"
      data-topic-bar={slug}
    >
      <span className="text-(--color-text-dim)">Showing</span>
      {topic}
      <span className="order-last flex min-w-0 basis-full items-center gap-2.5 overflow-hidden text-[12.5px] text-(--color-text-dim) lg:order-none lg:basis-auto">
        {!!branches && <span className="shrink-0">{`+ ${branches} branch${branches === 1 ? '' : 'es'}`}</span>}
        {x?.workers.map((w) => (
          <UnstyledButton
            key={w}
            className="inline-flex min-w-0 items-center gap-1.5 whitespace-nowrap underline-offset-2 hover:text-(--color-text) hover:underline"
            fz="inherit"
            title={w}
            data-agent={w}
            onClick={() => openAgentNamed(w)}
          >
            <span className="truncate">{w}</span>
            <StatusDot status={status(w)} />
          </UnstyledButton>
        ))}
      </span>
      <span className="ml-auto text-[12px] whitespace-nowrap text-(--color-text-dim) tabular-nums">{`${shown} of ${older + t.items.length}`}</span>
      <Button
        variant="default"
        size="compact-sm"
        fz={12.5}
        className="shrink-0"
        data-action="topic-clear"
        title="Show the whole chat (Esc)"
        aria-label="Show all"
        onClick={() => setTopic(desk, null)}
      >
        {wide ? 'Show all ×' : '×'}
      </Button>
    </div>
  );
}

/** Topics ▾, a PC's topbar's while its pane of topics is folded: Desk `desk`'s topics, each with its last time, its
 *  workers' dots and latest summary; a pick filters the chat to it. None while its chat has none. */
export function TopicsMenu({ desk }: { desk: string }) {
  const t = useTopics(desk);
  const slug = useShown(desk);
  const list = useNews(desk);
  const fold = useFolded();
  if (!t || !list.length || !fold) return null;
  const fresh = list.some((x) => x.fresh);
  return (
    <Indicator inline color="accent" size={7} offset={3} disabled={!fresh}>
      <Menu
        position="bottom-end"
        width={380}
        radius="md"
        classNames={{ itemLabel: 'min-w-0' }}
        onClose={() => markSeen(desk)}
      >
        <Menu.Target>
          <Button
            variant="default"
            size="compact-xs"
            radius="xl"
            fz={12}
            fw={600}
            c="dimmed"
            className="bg-transparent hover:bg-(--color-surface-2)"
            data-action="topics"
            title={fresh ? 'Show only one topic (some were updated since you last looked)' : 'Show only one topic'}
          >
            Topics ▾
          </Button>
        </Menu.Target>
        <Menu.Dropdown data-topics="">
          <Menu.Label>Topics</Menu.Label>
          {list.map((x) => (
            <Menu.Item
              key={x.slug}
              data-pick={x.slug}
              py={0}
              bg={x.slug === slug ? 'dark.5' : undefined}
              onClick={() => setTopic(desk, x.slug)}
            >
              <TopicRow x={x} on={x.slug === slug} />
            </Menu.Item>
          ))}
          <Menu.Divider />
          {slug && (
            <Menu.Item
              data-pick=""
              onClick={() => setTopic(desk, null)}
              rightSection={
                <Text span fz={11} c="dimmed">
                  Esc
                </Text>
              }
            >
              Show everything
            </Menu.Item>
          )}
          <Menu.Item
            disabled
            rightSection={<Text span fz={11} c="dimmed">{`${t.none} ${t.none === 1 ? 'item' : 'items'}`}</Text>}
          >
            Not in a topic
          </Menu.Item>
        </Menu.Dropdown>
      </Menu>
    </Indicator>
  );
}

// ⇥ and its way back: a panel's edge and an arrow (lucide's)
const PANEL = 'M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zM15 3v18';
const FOLD = icon(<path d={`${PANEL}M8 9l3 3-3 3`} />, 15);
const UNFOLD = icon(<path d={`${PANEL}M10 15l-3-3 3-3`} />, 16);
const Updated = ({ n, children }: { n: number; children: ReactNode }) =>
  !!n && (
    <span className={`${PILL} text-(--color-accent)`} data-topics-new={n}>
      {children}
    </span>
  );
// a row of the pane: the one picked with a bar at its left edge
const ROW = `relative block w-full pr-3.5 pl-4 text-left text-[13.5px] hover:bg-(--color-surface-2)/55 aria-[current=true]:bg-(--color-surface-2)
  aria-[current=true]:before:absolute aria-[current=true]:before:inset-y-1.5 aria-[current=true]:before:left-0 aria-[current=true]:before:w-[3px]
  aria-[current=true]:before:rounded-r-[3px] aria-[current=true]:before:bg-(--color-accent) aria-[current=true]:before:content-['']`;

/** Folds the pane (`on`) or opens it, the focus going on to the button that takes the clicked one's place. */
function foldPane(on: boolean): void {
  flushSync(() => setTopicsFolded(on));
  document.querySelector<HTMLElement>(`#topics-pane [data-action="topics-${on ? 'unfold' : 'fold'}"]`)?.focus();
}

/** A PC's right pane (app/App.tsx: a column while the Desk on show runs, its list once its chat is on show): Desk
 *  `desk`'s topics as Topics ▾ lists them, plus their workers by name; Everything at the top shows the whole chat, a
 *  topic it and its branches (picked again: all of it). Its head's count of those updated marks them all looked at; a Desk never
 *  looked at is looked at as the pane first shows it. ⇥ folds it to a strip (Topics ▾ back then). `covered`: an overlay
 *  is over it. */
export function TopicsPane({ desk, covered }: { desk: string; covered: boolean }) {
  const t = useTopics(desk);
  const slug = useShown(desk);
  const list = useNews(desk);
  const fold = useFolded();
  const { events, seen } = useActivity(desk);
  const running = useStore(() => !!deskNamed(desk)?.paneId);
  const first = useRef(''); // the Desk it made the first look at: once, not again as each read comes before the State
  useEffect(() => {
    if (running && !fold && !seen && events.length && first.current !== desk) {
      first.current = desk;
      markSeen(desk);
    }
  }, [running, fold, seen, events, desk]);
  useEffect(() => {
    for (const x of list) if (x.fresh && [x.slug, x.parent].includes(slug)) lookAt(desk, x.slug, x.news);
  }, [list, slug, desk]); // its branches' posts are on show with it
  if (!running) return null;
  const fresh = list.filter((x) => x.fresh).length;
  if (fold) {
    return (
      <aside id="topics-pane" data-folded="" aria-label="Topics" inert={covered} className="h-full">
        <UnstyledButton
          className="flex h-full w-full flex-col items-center gap-2.5 border-l border-(--color-border) bg-(--color-surface) pt-3.5 text-(--color-text-dim) hover:bg-(--color-surface-2) hover:text-(--color-text)"
          data-action="topics-unfold"
          aria-label={fresh ? `Show the topics, ${fresh} updated` : 'Show the topics'}
          title="Show the topics"
          onClick={() => foldPane(false)}
        >
          {UNFOLD}
          <Updated n={fresh}>{fresh}</Updated>
          <span className="text-[12px] font-semibold tracking-[0.04em] [writing-mode:vertical-rl]">Topics</span>
        </UnstyledButton>
      </aside>
    );
  }
  return (
    <aside
      id="topics-pane"
      aria-label="Topics"
      inert={covered}
      className="relative flex h-full min-h-0 flex-col border-l border-(--color-border) bg-(--color-bg)"
    >
      <ResizeHandle panel={PANELS.topics} className="-left-1" />
      <header className="flex h-[52px] shrink-0 items-center gap-2 border-b border-(--color-border) pr-3 pl-4">
        <Text fw={700} fz={15}>
          Topics
        </Text>
        <Text span fz={12} c="dimmed" className="tabular-nums">
          {t?.list.length}
        </Text>
        {!!fresh && (
          <UnstyledButton
            data-action="topics-seen"
            title="Updated since you last looked: mark them all as looked at"
            onClick={() => markSeen(desk)}
          >
            <Updated n={fresh}>{`${fresh} updated`}</Updated>
          </UnstyledButton>
        )}
        <ActionIcon
          variant="subtle"
          color="gray"
          size={26}
          className="ml-auto"
          data-action="topics-fold"
          aria-label="Hide the topics"
          title="Hide the topics (the chat takes their room)"
          onClick={() => foldPane(true)}
        >
          {FOLD}
        </ActionIcon>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain pt-1.5 pb-5">
        <UnstyledButton
          className={ROW}
          aria-current={!slug}
          data-pick=""
          title="Show the whole chat (Esc)"
          onClick={() => setTopic(desk, null)}
        >
          <span className="flex items-center gap-2 py-2">
            <span className="min-w-0 flex-1 truncate font-semibold">Everything</span>
            <Text span fz={11} c="dimmed" className="shrink-0 tabular-nums">
              {t && `${t.items.length} ${t.items.length === 1 ? 'item' : 'items'}`}
            </Text>
          </span>
        </UnstyledButton>
        <div className="mx-4 my-1 h-px bg-(--color-border)" />
        {list.map((x) => (
          <UnstyledButton
            key={x.slug}
            className={ROW}
            aria-current={x.slug === slug}
            data-pick={x.slug}
            title={`Show only # ${x.slug} in the chat`}
            onClick={() => setTopic(desk, x.slug === slug ? null : x.slug)}
          >
            <TopicRow x={x} on={x.slug === slug} names />
          </UnstyledButton>
        ))}
        {t && (
          <Text fz={12} c="dimmed" px={16} pt={10}>
            {t.list.length
              ? `${t.none} ${t.none === 1 ? 'item is' : 'items are'} in no topic.`
              : 'No topics yet: the Desk tags its posts with them.'}
          </Text>
        )}
      </div>
    </aside>
  );
}

/** A phone's list of Desk `desk`'s topics (topicList), a sheet from the bottom: a pick filters the chat to it. */
export function TopicSheet({ desk }: { desk: string }) {
  const open = useListOpen(desk);
  useEffect(
    () => () => {
      if (topicList.get()?.name === desk) topicList.close(false);
    },
    [desk],
  ); // gone with its Desk: not open again on the next one (another Desk's list, which a Back is just showing, stays)
  const t = useTopics(desk);
  const slug = useShown(desk);
  const list = useNews(desk);
  useEffect(() => {
    if (open) return () => markSeen(desk);
  }, [open, desk]); // closed: looked at
  if (!open || !t) return null;
  const rows = list.map((x) => ({
    action: `topic-${x.slug}`,
    label: <TopicRow x={x} on={x.slug === slug} />,
    run: () => setTopic(desk, x.slug),
  }));
  const all = slug ? [{ action: 'show-all', label: 'Show everything', run: () => setTopic(desk, null) }] : [];
  return (
    <RowSheet
      title="Topics"
      note={
        t.list.length
          ? `${t.none} ${t.none === 1 ? 'item is' : 'items are'} in no topic.`
          : 'No topics yet: the Desk tags its posts with them.'
      }
      label="Topics"
      hook={{ 'data-topic-sheet': '' }}
      groups={[rows, all].filter((g) => g.length)}
      close={() => topicList.close(false)}
    />
  );
}

/** A phone's topbar's Topics, on its corner how many were updated since the user last looked; it opens the list
 *  (TopicSheet). None until the Desk's chat on show has given its topics. */
export function TopicsButton({ desk }: { desk: string }) {
  const t = useTopics(desk);
  const list = useNews(desk);
  const open = useListOpen(desk);
  const wide = useWide();
  if (wide || !t) return null;
  const fresh = list.filter((x) => x.fresh).length;
  return (
    <Indicator
      inline
      color="accent"
      size={16}
      offset={3}
      disabled={!fresh}
      className="shrink-0"
      label={
        <span className="px-0.5 text-[11px] font-bold" data-topics-new={fresh}>
          {fresh}
        </span>
      }
    >
      <Button
        variant="subtle"
        color="gray"
        size="compact-sm"
        px={6}
        fz={13}
        fw={700}
        c="dimmed"
        data-action="topics-sheet"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={fresh ? `Topics, ${fresh} updated since you last looked` : 'Topics'}
        onClick={() => topicList.open(desk)}
      >
        Topics
      </Button>
    </Indicator>
  );
}
