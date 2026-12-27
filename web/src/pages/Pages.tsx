/**
 * pages/Pages.tsx — a Desk's HTML pages (a worker's, shown by the Desk's page tool: internal/app/pages.go), a line each
 * (PageRows), its title and its last update, opened in a tab of its own: on a PC the right pane's lower part, under the
 * topics (PagesPane), on a phone the second list of the topics' sheet (topics/Topics.tsx's TopicSheet). Older versions
 * and deleting are at /page/, the bridge's own list of every Desk's (DeskBar.tsx's ⋮).
 */
import { Text } from '@mantine/core';
import { useEffect, useState } from 'react';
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

/** The right pane's lower part, Desk `desk`'s pages: at most half of it, and the topics' too, each scrolling on its own;
 *  what one doesn't fill is the other's (max-h-max: no taller than what is in it). */
export function PagesPane({ desk }: { desk: string }) {
  const pages = usePages(desk);
  return (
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
      </header>
      <div className="min-h-0 flex-auto overflow-y-auto overscroll-contain pb-2">
        {pages && <PageRows pages={pages} />}
      </div>
    </section>
  );
}
