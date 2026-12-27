/**
 * pages/Pages.tsx — a Desk's HTML pages (a worker's, shown by the Desk's page tool: internal/app/pages.go), opened in a
 * tab of its own. On a PC a line each (PageRows) in the right pane's lower part, under the topics (PagesPane), whose Manage
 * (ManagePages) floats the list with older versions and deleting (PageList.tsx) over the chat; that list itself is the
 * second one of a phone's topics' sheet (topics/Topics.tsx's TopicSheet). Every Desk's are at /page/, the bridge's own list
 * (DeskBar.tsx's ⋮).
 */
import { Button, Popover, Text } from '@mantine/core';
import { type ReactElement, type ReactNode, useEffect, useState } from 'react';
import { lazyScreen } from '../app/lazy.tsx';
import { apiGet } from '../shared/api.ts';
import { deskNamed, store, useStore } from '../shared/store.ts';
import { dueLabel } from '../todos/todos.ts';
import type { DeskPage, PagesResponse } from '../types.ts';

/** Desk `desk`'s pages, the last updated first (null: not read yet), read while `on`, again as the State's `pages` moves
 *  or the link comes back. */
export function usePages(desk: string, on = true): DeskPage[] | null {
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
  }, [desk, rev, up, on]);
  return read?.desk === desk ? read.pages : null;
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

/** The right pane's lower part, Desk `desk`'s pages: at most half of it, and the topics' too, each scrolling on its own;
 *  what one doesn't fill is the other's (max-h-max: no taller than what is in it). */
export function PagesPane({ desk }: { desk: string }) {
  const pages = usePages(desk);
  return (
    <ManagePages key={desk} desk={desk} pages={pages}>
      {(manage) => (
        <section
          className="mt-auto flex max-h-max min-h-0 flex-1 flex-col border-t border-(--color-border)"
          aria-label="Pages"
          data-pages-pane=""
        >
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
