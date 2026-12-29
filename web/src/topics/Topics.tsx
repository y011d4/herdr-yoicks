/**
 * topics/Topics.tsx — a running Desk's chat by topic (store.ts's deskTopics): the bar over the chat while it is filtered
 * to one (TopicBar), and the list to pick one from: a PC's right pane (TopicsPane), or the topbar's Topics ▾ while that is
 * folded (TopicsMenu); a phone's drawer (TopicSheet), by a swipe or its topbar's Topics (TopicsButton). The list is newest update
 * first, a topic's branches tied to it by a bar (TopicRow; the family where its newest is), shut under a line that says what
 * they hide until it is picked or that tapped (useRows, Branches), the time of each topic updated since the user last looked
 * in a pill (When; useNews, over activity.ts). A topic's view has its branches' posts too; a branch's a link back (BranchedFrom).
 * A topic's color, by its slug (shared/topic-colors.ts), is a small square before its name wherever it shows (TopicMark), but
 * on the bar, which is filled with it.
 * Closing a list is that look (markSeen), so the pills stay while it is open; the pane is never closed: the topics on show
 * there are looked at on this device (lookAt), and its head's "n updated" is the look at all of them.
 */
import { ActionIcon, Box, Button, Indicator, Menu, OptionalPortal, Text, UnstyledButton } from '@mantine/core';
import {
  type CSSProperties,
  Fragment,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { flushSync } from 'react-dom';
import { paneNamed } from '../app/nav.ts';
import { isOverlay } from '../app/routes.ts';
import { historySheet, useSheetEscape } from '../app/sheet.ts';
import { PageList, PagesPane, useNewPages, usePages } from '../pages/Pages.tsx';
import { FOLD_LINE, Head, Note, ROW_COLOR } from '../shared/Column.tsx';
import { PANELS, ResizeHandle } from '../shared/Resize.tsx';
import { panelMark } from '../shared/RowTouch.tsx';
import { icon } from '../shared/rows.tsx';
import { SideDrawer } from '../shared/SideDrawer.tsx';
import { StatusDot } from '../shared/Status.tsx';
import { stored } from '../shared/storage.ts';
import { deskNamed, deskTopics, emit, olderPosts, setTopic, store, type TopicInfo, useStore } from '../shared/store.ts';
import { topicColor, topicCss } from '../shared/topic-colors.ts';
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
    <Text span fz={12} c="dimmed" className="shrink-0 tabular-nums">
      {time(x.last)}
    </Text>
  );

const Dots = ({ workers }: { workers: string[] }) => (
  <span className="flex min-w-2 shrink-0 justify-end gap-1">
    {workers
      .filter((w) => status(w) !== 'stopped')
      .map((w) => (
        <span key={w} className="inline-flex">
          <StatusDot status={status(w)} />
          <span className="sr-only">{`, ${workers.length > 1 ? `${w} ` : ''}${status(w)}`}</span>
        </span>
      ))}
  </span>
);

/** Topic `x` in a list (the pane's, the menu's, the sheet's), its row's whole content: name, last time (When), the status of
 *  each worker still there (a dot's slot kept with none, so the times line up), latest summary, brighter on news or picked
 *  (`on`), workers by name (`names`: of several, each with its dot). A branch is indented and its name lighter, and a bar
 *  of its parent's color runs from the parent's mark down past its branches: each row draws its part to its edges, so
 *  nothing may come between two rows. */
function TopicRow({ x, on, names }: { x: News; on: boolean; names?: boolean }) {
  return (
    <span
      className="relative flex flex-col justify-center py-2 whitespace-normal in-[.topic-drawer]:min-h-12 data-under:pl-6"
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
        <Dots workers={x.workers} />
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

/** The line under topic `slug`'s row that opens and shuts its `n` branches (`open`), its button's whole content; of those it
 *  hides (`hidden`), the newest news, else the newest time, and the workers' statuses. */
const Branches = ({ slug, n, open, hidden }: { slug: string; n: number; open: boolean; hidden: News[] }) => (
  <span className={`${FOLD_LINE} relative pl-3.5 in-[.topic-drawer]:min-h-12`} data-branches={slug}>
    <Box component="span" bg={topicColor(slug)} className="absolute inset-y-0 left-[3px] w-0.5" />
    {panelMark(open)}
    {`${n} branch${n === 1 ? '' : 'es'}`}
    <span className="sr-only">{` of ${slug}`}</span>
    <span className="ml-auto" />
    {!!hidden.length && <When x={hidden.find((b) => b.fresh) ?? hidden[0]} />}
    <Dots workers={[...new Set(hidden.flatMap((b) => b.workers))]} />
  </span>
);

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

/** Desk `desk`'s topic on show, its topics (useNews) and a list's rows of them: branches only while their topic is open, as the
 *  family on show is until a tap on a line of theirs (`fold`: its button), good until the next pick; the one on show always. */
function useRows(desk: string) {
  const slug = useShown(desk);
  const list = useNews(desk);
  const [tapped, setTapped] = useState<string[]>();
  const pick = useStore(() => store.topic); // a new one at each pick, of the same topic too
  useEffect(() => setTapped(undefined), [pick, desk]);
  const all = tapped ?? [list.find((x) => x.slug === slug)?.parent ?? slug];
  const shown = (x: News): boolean => !x.parent || all.includes(x.parent) || x.slug === slug;
  const rows = list.filter(shown).map((x) => {
    const under = list.filter((b) => b.parent === x.slug);
    const open = all.includes(x.slug);
    const fold = {
      'aria-expanded': open,
      onClick: () => setTapped(open ? all.filter((s) => s !== x.slug) : [...all, x.slug]),
      children: <Branches slug={x.slug} n={under.length} open={open} hidden={under.filter((b) => !shown(b))} />,
    };
    return { ...x, fold: under.length ? fold : null };
  });
  return { slug, list, rows };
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

// the bar's words: two lines, on a PC one while they fit
const WHAT =
  'flex h-full min-w-0 flex-1 flex-col justify-center lg:flex-row lg:flex-wrap lg:content-center lg:items-center lg:justify-start lg:gap-x-2.5';
/** Over Desk `desk`'s chat while it is filtered to a topic, filled with its color (the chat's frame has it too: ChatLog.tsx)
 *  so that it shows at a glance, dark enough that red reads as a topic, not as an error: Only, the topic (on a phone it opens the list), how many branches are shown with it, how
 *  many of the chat's items it shows, and Show all. A screen reader hears it come and go. */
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
  const used = useRef(false); // nothing to say of a chat never filtered
  if (slug) used.current = true;
  const older = useStore(() => olderPosts(desk, slug)).length; // the posts the chat's items don't reach
  const said = (
    <div className="sr-only" role="status">
      {slug ? `Showing only the topic ${slug}` : used.current && 'Showing the whole chat'}
    </div>
  );
  if (!slug || !t) return said;
  const family = topicFamily(slug, t.list);
  const branches = family.length - 1;
  const shown =
    older + t.items.filter((it) => t.of.get(it)!.some((s) => family.includes(s)) || t.pending.includes(it)).length;
  const what = (
    <>
      <span className="flex max-w-full items-baseline gap-1.5 leading-5">
        {'Only '}
        <span className="min-w-0 truncate text-[15px] font-bold" title={slug}>{`# ${slug}`}</span>
        {!wide && <span aria-hidden="true">▾</span>}
      </span>
      <span className="max-w-full truncate text-[12px] leading-4 tabular-nums">
        {!!branches && `+ ${branches} branch${branches === 1 ? '' : 'es'} · `}
        {`${shown} of ${older + t.items.length} messages`}
      </span>
    </>
  );
  return (
    <>
      {said}
      <div
        className="flex h-12 shrink-0 items-center gap-2.5 bg-[color-mix(in_srgb,var(--topic)_55%,#000)] px-3.5 text-[13px] text-white lg:h-10 lg:px-(--wide-gutter)"
        style={{ '--topic': topicCss(slug) } as CSSProperties}
        data-topic-bar={slug}
      >
        {wide ? (
          <div className={WHAT}>{what}</div>
        ) : (
          <UnstyledButton
            className={WHAT}
            fz="inherit"
            title="Pick another topic"
            aria-haspopup="dialog"
            onClick={() => topicList.open(desk)}
          >
            {what}
          </UnstyledButton>
        )}
        <Button
          variant="white"
          color="dark"
          size="compact-md"
          h={32}
          fz={13}
          className="shrink-0"
          data-action="topic-clear"
          title="Show the whole chat (Esc)"
          onClick={() => setTopic(desk, null)}
        >
          Show all
        </Button>
      </div>
    </>
  );
}

/** Topics ▾, a PC's topbar's while its pane of topics is folded: Desk `desk`'s topics, each with its last time, its
 *  workers' dots and latest summary; a pick filters the chat to it. None while its chat has none. */
export function TopicsMenu({ desk }: { desk: string }) {
  const t = useTopics(desk);
  const { slug, list, rows } = useRows(desk);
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
          {rows.map((x) => (
            <Fragment key={x.slug}>
              <Menu.Item
                data-pick={x.slug}
                py={0}
                bg={x.slug === slug ? 'dark.5' : undefined}
                onClick={() => setTopic(desk, x.slug)}
              >
                <TopicRow x={x} on={x.slug === slug} />
              </Menu.Item>
              {x.fold && <Menu.Item py={0} closeMenuOnClick={false} {...x.fold} />}
            </Fragment>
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
const FOLD = icon(`${PANEL}M8 9l3 3-3 3`, 15);
const UNFOLD = icon(`${PANEL}M10 15l-3-3 3-3`, 16);
const Updated = ({ n, children }: { n: number; children: ReactNode }) =>
  !!n && (
    <span className={`${PILL} text-(--color-accent)`} data-topics-new={n}>
      {children}
    </span>
  );

/** A list's row of what is on show, by its aria-current: brighter, a bar at its left edge. */
const CURRENT = `relative aria-[current=true]:bg-(--color-surface-2)
  aria-[current=true]:before:absolute aria-[current=true]:before:inset-y-1.5 aria-[current=true]:before:left-0 aria-[current=true]:before:w-[3px]
  aria-[current=true]:before:rounded-r-[3px] aria-[current=true]:before:bg-(--color-accent) aria-[current=true]:before:content-['']`;
// a row of the pane: the one picked with a bar at its left edge
const ROW = `${CURRENT} ${ROW_COLOR} block w-full px-4 text-left text-[14px]`;

/** The focus on to the first of `to` that is in the pane, else to the button that folds or opens it. */
function focusIn(...to: string[]): void {
  const at = (sel: string) => document.querySelector<HTMLElement>(`#topics-pane ${sel}`);
  [...to, ':is([data-action="topics-fold"], [data-action="topics-unfold"])']
    .map(at)
    .find((el) => el)
    ?.focus();
}
const NEWEST = '[data-pages-pane] a'; // the pages' first
/** The pages are on show: one pressed on the strip before has the focus wait on their part, unless the user moved it. */
const toNewest = (): void => {
  if (document.activeElement?.matches('[data-pages-pane]')) focusIn(NEWEST);
};

/** Folds the pane (`on`) or opens it, the focus going on to the first of `to` in it, else to the button that takes the clicked one's place. */
function foldPane(on: boolean, ...to: string[]): void {
  flushSync(() => setTopicsFolded(on));
  focusIn(...to);
}

/** A row of the pane's going with the focus on it, a branch's as its family shuts: on to its topic's. */
const passFocus = (el: HTMLElement | null) => () => {
  const up = el === document.activeElement && el?.querySelector<HTMLElement>('[data-under]')?.dataset.under;
  if (up) document.querySelector<HTMLElement>(`#topics-pane [data-pick="${up}"]`)?.focus();
};

/** A PC's right pane (app/App.tsx: a column while the Desk on show runs, its list once its chat is on show): Desk
 *  `desk`'s topics as Topics ▾ lists them, plus their workers by name; Everything at the top shows the whole chat, a
 *  topic it and its branches (picked again: all of it). Its head's count of those updated marks them all looked at; a Desk never
 *  looked at is looked at as the pane first shows it. Under them the Desk's pages (pages/Pages.tsx). ⇥ folds both to a strip
 *  (Topics ▾ back then), a button for each with how many are new. `covered`: an overlay is over it. */
export function TopicsPane({ desk, covered }: { desk: string; covered: boolean }) {
  const t = useTopics(desk);
  const { slug, list, rows } = useRows(desk);
  const fold = useFolded();
  const { events, seen } = useActivity(desk);
  const running = useStore(() => !!deskNamed(desk)?.paneId);
  const pages = usePages(desk, running, fold); // again as it opens: the read behind the strip may have failed
  const newPages = useNewPages(desk, pages, !fold);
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
    const button = (name: string, n: number, what: string, ...to: string[]) => (
      <UnstyledButton
        className="flex w-full flex-col items-center gap-2 border-b border-(--color-border) py-3.5 text-(--color-text-dim) last:flex-1 last:border-0 hover:bg-(--color-surface-2) hover:text-(--color-text)"
        data-action={`${name.toLowerCase()}-unfold`}
        aria-label={`Show the ${name.toLowerCase()}${n ? `, ${n} ${what}` : ''}`}
        title={`Show the ${name.toLowerCase()}`}
        onClick={() => foldPane(false, ...to)}
      >
        {!to.length && UNFOLD}
        <span className="text-[13px] font-semibold tracking-[0.04em] [writing-mode:vertical-rl]">{name}</span>
        <Updated n={n}>{n}</Updated>
      </UnstyledButton>
    );
    return (
      <aside
        id="topics-pane"
        data-folded=""
        aria-label="Topics and pages"
        inert={covered}
        className="flex h-full flex-col border-l border-(--color-border) bg-(--color-bg)"
      >
        {button('Topics', fresh, 'updated')}
        {button('Pages', newPages, 'new', NEWEST, `[data-pages-pane]${pages ? ':has([data-lazy])' : ''}`)}
      </aside>
    );
  }
  return (
    <aside
      id="topics-pane"
      aria-label="Topics and pages"
      inert={covered}
      className="relative flex h-full min-h-0 flex-col border-l border-(--color-border) bg-(--color-bg)"
    >
      <ResizeHandle panel={PANELS.topics} className="-left-1" />
      <section id="topics-list" className="flex max-h-max min-h-0 flex-[var(--topics-share,50)_1_0px] flex-col">
        <Head name="Topics" n={t?.list.length}>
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
            className="mr-0.5 ml-auto"
            data-action="topics-fold"
            aria-label="Hide the topics and pages"
            title="Hide the topics and pages (the chat takes their room)"
            onClick={() => foldPane(true)}
          >
            {FOLD}
          </ActionIcon>
        </Head>
        <div className="min-h-0 flex-auto overflow-y-auto overscroll-contain pt-1.5 pb-5">
          <UnstyledButton
            className={ROW}
            aria-current={!slug}
            data-pick=""
            title="Show the whole chat (Esc)"
            onClick={() => setTopic(desk, null)}
          >
            {/* a row as the topics' (TopicRow), its square gray: no topic's color */}
            <span className="flex items-center gap-1.5 py-2 leading-5">
              <span className="size-2 rounded-[2px] bg-(--color-text-dim)" />
              <span className="mr-auto font-semibold">Everything</span>
              <Text span fz={12} c="dimmed" className="tabular-nums">
                {t && `${t.items.length} ${t.items.length === 1 ? 'item' : 'items'}`}
              </Text>
              <Dots workers={[]} />
            </span>
          </UnstyledButton>
          {rows.map((x) => (
            <Fragment key={x.slug}>
              <UnstyledButton
                ref={passFocus}
                className={ROW}
                aria-current={x.slug === slug}
                data-pick={x.slug}
                title={`Show only # ${x.slug} in the chat`}
                onClick={() => setTopic(desk, x.slug === slug ? null : x.slug)}
              >
                <TopicRow x={x} on={x.slug === slug} names />
              </UnstyledButton>
              {x.fold && <UnstyledButton className={ROW} {...x.fold} />}
            </Fragment>
          ))}
          {t && (
            <Note>
              {t.list.length
                ? `${t.none} ${t.none === 1 ? 'item is' : 'items are'} in no topic.`
                : 'No topics yet: the Desk tags its posts with them.'}
            </Note>
          )}
        </div>
      </section>
      <PagesPane desk={desk} pages={pages} shown={toNewest} />
    </aside>
  );
}

// stable, for useSheetEscape
const closeList = (): void => topicList.close(false);

/** A phone's list of Desk `desk`'s topics (topicList), a drawer from the right (shared/SideDrawer.tsx), where a PC has them: a
 *  finger going left over the chat pulls it out. A pick filters the chat to it. Its other tab has the Desk's pages
 *  (pages/Pages.tsx); it opens on the topics. The tabs are at its bottom, in the thumb's reach. */
export function TopicSheet({ desk }: { desk: string }) {
  const open = useListOpen(desk);
  const wide = useWide();
  useEffect(
    () => () => {
      if (topicList.get()?.name === desk) topicList.close(false);
    },
    [desk],
  ); // gone with its Desk: not open again on the next one (another Desk's list, which a Back is just showing, stays)
  const t = useTopics(desk);
  const { slug, rows } = useRows(desk);
  const pages = usePages(desk, open);
  const [onPages, setOnPages] = useState(false);
  const newPages = useNewPages(desk, pages, open && onPages);
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (open) return () => markSeen(desk);
  }, [open, desk]); // closed: looked at
  if (!t || (wide && !open)) return null;
  const row = (action: string, what: ReactNode, onClick: () => void, aria?: { [aria: `aria-${string}`]: boolean }) => (
    <UnstyledButton
      data-action={action}
      className={`${CURRENT} block min-h-12 w-full px-4 text-[16px] hover:bg-(--color-border) active:bg-(--color-border)`}
      onClick={onClick}
      {...aria}
    >
      {what}
    </UnstyledButton>
  );
  const pick = (to: string | null) => () => {
    closeList();
    setTopic(desk, to);
  };
  const tab = (name: string, n: number | undefined, on: boolean, fresh = 0) => (
    <UnstyledButton
      role="tab"
      aria-selected={on}
      data-n={n}
      className="h-11 flex-1 border-t-2 border-transparent text-center text-(--color-text-dim) aria-selected:border-(--color-accent) aria-selected:text-(--color-text)"
      onClick={() => {
        list.current!.scrollTop = 0; // the other list from its top
        setOnPages(name === 'Pages');
      }}
    >
      {name} {n}
      {!!fresh && ' '}
      <Updated n={fresh}>{`${fresh} new`}</Updated>
    </UnstyledButton>
  );
  return (
    <OptionalPortal>
      <SideDrawer
        side="right"
        sheet={topicList}
        open={() => topicList.open(desk)}
        close={closeList}
        reset={() => setOnPages(false)}
        label="Topics"
        hook="data-topic-sheet"
        className="topic-drawer flex flex-col"
      >
        <div ref={list} data-topics-list="" className="min-h-0 flex-1 overflow-y-auto overscroll-contain pt-2">
          {onPages ? (
            pages && <PageList desk={desk} pages={pages} close={closeList} />
          ) : (
            <>
              <Text fz={12} c="dimmed" px={16} pb={6} data-sheet-note="">
                {t.list.length
                  ? `${t.none} ${t.none === 1 ? 'item is' : 'items are'} in no topic.`
                  : 'No topics yet: the Desk tags its posts with them.'}
              </Text>
              {rows.map((x) => (
                <Fragment key={x.slug}>
                  {row(`topic-${x.slug}`, <TopicRow x={x} on={x.slug === slug} />, pick(x.slug), {
                    'aria-current': x.slug === slug,
                  })}
                  {x.fold &&
                    row(`branches-${x.slug}`, x.fold.children, x.fold.onClick, {
                      'aria-expanded': x.fold['aria-expanded'],
                    })}
                </Fragment>
              ))}
              {slug && (
                <div className="mt-1 border-t border-(--color-border) pt-1">
                  {row('show-all', 'Show everything', pick(null))}
                </div>
              )}
            </>
          )}
        </div>
        <div role="tablist" className="flex shrink-0 border-t border-(--color-border)">
          {tab('Topics', t.list.length, !onPages)}
          {tab('Pages', pages?.length, onPages, newPages)}
        </div>
        <UnstyledButton
          data-action="sheet-cancel"
          onClick={closeList}
          className="mb-2 flex min-h-12 shrink-0 items-center justify-center text-[16px] text-(--color-text-dim) hover:bg-(--color-border) active:bg-(--color-border)"
        >
          Cancel
        </UnstyledButton>
      </SideDrawer>
    </OptionalPortal>
  );
}

/** A phone's topbar's Topics, on its corner how many topics and pages were updated since the user last looked; it opens the
 *  list (TopicSheet). None until the Desk's chat on show has given its topics. */
export function TopicsButton({ desk }: { desk: string }) {
  const t = useTopics(desk);
  const list = useNews(desk);
  const open = useListOpen(desk);
  const wide = useWide();
  const newPages = useNewPages(desk, usePages(desk, !wide), false);
  if (wide || !t) return null;
  const fresh = list.filter((x) => x.fresh).length + newPages;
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
        aria-label={`Topics and pages${fresh ? `, ${fresh} updated since you last looked` : ''}`}
        onClick={() => topicList.open(desk)}
      >
        Topics
      </Button>
    </Indicator>
  );
}
