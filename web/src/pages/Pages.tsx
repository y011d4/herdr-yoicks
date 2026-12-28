/**
 * pages/Pages.tsx — a Desk's HTML pages (a worker's, shown by the Desk's page tool: internal/app/pages.go), opened in a
 * tab of its own. On a PC a line each (PageRows) in the right pane's lower part, under the topics (PagesPane), whose Manage
 * (ManagePages) floats the list with older versions and deleting (PageList.tsx) over the chat; that list itself is the
 * second one of a phone's topics' sheet (topics/Topics.tsx's TopicSheet), and on a stopped Desk's screen
 * (chat/StoppedDesk.tsx).
 */
import { Button, Popover, Text } from '@mantine/core';
import { type ReactElement, type ReactNode, useEffect, useState } from 'react';
import { lazyScreen } from '../app/lazy.tsx';
import { apiGet } from '../shared/api.ts';
import { PANELS, ResizeHandle } from '../shared/Resize.tsx';
import { stored } from '../shared/storage.ts';
import { deskNamed, emit, store, useStore } from '../shared/store.ts';
import { dueLabel } from '../todos/todos.ts';
import type { DeskPage, PagesResponse } from '../types.ts';

/** Desk `desk`'s pages, the last updated first (null: not read yet), read while `on`, again as the State's `pages` moves,
 *  the link comes back or `again` changes. */
export function usePages(desk: string, on = true, again?: boolean): DeskPage[] | null {
  const rev = useStore(() => deskNamed(desk)?.pages);
  const up = useStore(() => store.wsConnected);
  const [read, setRead] = useState<PagesResponse & { desk: string }>();
  useEffect(() => {
    if (!on) return;
    let live = true;
    apiGet<PagesResponse>(`/api/orchestrators/${encodeURIComponent(desk)}/pages`).then(
      (r) => live && setRead({ ...r, desk }),
      () => {}, // the last read stays
    );
    return () => {
      live = false;
    };
  }, [desk, rev, up, on, again]);
  return read?.desk === desk ? read.pages : null;
}

// by Desk: the newest page's time (its last update) as the Desk's list was last on show in this browser
const STORAGE_SEEN = 'herdr_pages_seen';
const seenNow = (): Record<string, number> => stored(STORAGE_SEEN, {});

/** How many of Desk `desk`'s `pages` came or changed since their list was last on show here (`on`: it is now); none before
 *  a first read. The mark only moves on, so two lists on show can't take it back and forth. */
export function useNewPages(desk: string, pages: DeskPage[] | null, on: boolean): number {
  const seen = useStore(() => seenNow()[desk]);
  const last = pages ? (pages[0]?.at ?? 0) : null;
  useEffect(() => {
    if (last === null || (seen !== undefined && (!on || last <= seen))) return;
    try {
      localStorage.setItem(STORAGE_SEEN, JSON.stringify({ ...seenNow(), [desk]: last }));
    } catch {
      return; // not kept: with none kept before, none is new
    }
    emit();
  }, [desk, last, on, seen]);
  return on ? 0 : (pages ?? []).filter((p) => p.at > (seen ?? Infinity)).length;
}

export const PageRows = ({ pages }: { pages: DeskPage[] }) =>
  pages.length ? (
    pages.map((p) => (
      <a
        key={p.id}
        className="flex h-12 items-center gap-2 pr-3.5 pl-4 text-[15px] text-(--color-text) no-underline hover:bg-(--color-surface-2)/55 lg:h-8 lg:text-[13.5px]"
        href={`/page/${p.id}`}
        target="_blank"
        title={p.title}
        rel="noopener"
      >
        <span className="min-w-0 flex-1 truncate">{p.title}</span>
        <Text span fz={11} c="dimmed" className="shrink-0 tabular-nums">
          {dueLabel(p.at, Date.now()).text.replace(/^today /, '')}
        </Text>
      </a>
    ))
  ) : (
    <Text fz={12} c="dimmed" px={16} py={10}>
      No pages yet: ask the Desk for one, for a table, a chart or a mock-up.
    </Text>
  );

/** Older versions and deleting too. */
export const PageList = lazyScreen(() => import('./PageList.tsx').then((m) => m.PageList));

/** Manage, and the list it floats (PageList) beside what `children` draws around it: all there is to move when the button
 *  goes somewhere else. No button without pages. Escape in the list is its own: a filtered chat's would show it whole. */
function ManagePages({
  desk,
  pages,
  children,
}: {
  desk: string;
  pages: DeskPage[] | null;
  children: (button: ReactNode) => ReactElement;
}) {
  const [open, setOpen] = useState(false);
  const some = !!pages?.length;
  useEffect(() => {
    if (!some) setOpen(false); // the last one deleted: the next one made must not open it again
  }, [some]);
  return (
    <Popover
      opened={open && some}
      onChange={setOpen}
      position="left-end"
      offset={8}
      width={520}
      radius="md"
      trapFocus
      returnFocus
      withRoles={false}
    >
      <Popover.Target>
        {children(
          some && (
            <Button
              variant="subtle"
              color="gray"
              size="compact-xs"
              fz={12}
              c="dimmed"
              className="ml-auto"
              data-action="pages-manage"
              aria-expanded={open}
              title="Older versions, and deleting"
              onClick={() => setOpen(!open)}
            >
              Manage
            </Button>
          ),
        )}
      </Popover.Target>
      <Popover.Dropdown
        role="dialog"
        aria-label="Pages"
        data-own-escape=""
        p={0}
        className="flex max-h-[min(640px,80vh)] flex-col overflow-hidden"
      >
        <PageList desk={desk} pages={pages ?? []} close={() => setOpen(false)} />
      </Popover.Dropdown>
    </Popover>
  );
}

/** The right pane's lower part, Desk `desk`'s `pages`: at most half of it, and the topics' too, or what the handle between
 *  them set, each scrolling on its own; what one doesn't fill is the other's (max-h-max: no taller than what is in it). */
export function PagesPane({ desk, pages }: { desk: string; pages: DeskPage[] | null }) {
  return (
    <ManagePages key={desk} desk={desk} pages={pages}>
      {(manage) => (
        <section
          className="relative mt-auto flex max-h-max min-h-0 flex-[calc(100-var(--topics-share,50))_1_0px] flex-col border-t border-(--color-border) outline-none"
          aria-label="Pages"
          data-pages-pane=""
          tabIndex={-1} // where the focus waits for them (topics/Topics.tsx); kept once they are read: Chrome blurs without
        >
          <ResizeHandle panel={PANELS.split} className="-top-1" />
          <header className="flex h-11 shrink-0 items-center gap-2 pr-3 pl-4">
            <Text fw={700} fz={15}>
              Pages
            </Text>
            <Text span fz={12} c="dimmed" className="tabular-nums">
              {pages?.length}
            </Text>
            {manage}
          </header>
          <div className="min-h-0 flex-auto overflow-y-auto overscroll-contain pb-2">
            {pages && <PageRows pages={pages} />}
          </div>
        </section>
      )}
    </ManagePages>
  );
}
