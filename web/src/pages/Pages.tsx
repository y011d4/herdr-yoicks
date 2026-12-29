/**
 * pages/Pages.tsx — a Desk's HTML pages (a worker's, shown by the Desk's page tool: internal/app/pages.go), each opened in a
 * tab of its own by its line; its ⋯ has its older versions, Ask the orchestrator and Delete…, Select ticks several to delete. One list
 * (PageList) wherever they show: a PC's right pane, under the topics (PagesPane), the second one of a phone's topics' drawer
 * (topics/Topics.tsx's TopicSheet), and a stopped Desk's screen (chat/StoppedDesk.tsx).
 */
import { useEffect, useState } from 'react';
import { lazyScreen } from '../app/lazy.tsx';
import { apiGet } from '../shared/api.ts';
import { PART } from '../shared/Column.tsx';
import { PANELS, ResizeHandle } from '../shared/Resize.tsx';
import { stored } from '../shared/storage.ts';
import { deskNamed, emit, store, useStore } from '../shared/store.ts';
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

/** The list wherever they show: in a chunk of its own (app/lazy.tsx). */
export const PageList = lazyScreen(() => import('./PageList.tsx').then((m) => m.PageList));

/** The right pane's lower part, PageList's: at most half of it, and the topics' too, or what the handle between
 *  them set, each scrolling on its own; what one doesn't fill is the other's (max-h-max: no taller than what is in it). */
export function PagesPane(props: { desk: string; pages: DeskPage[] | null; shown: () => void }) {
  return (
    <section
      className={`${PART} relative mt-auto flex max-h-max min-h-0 flex-[calc(100-var(--topics-share,50))_1_0px] flex-col outline-none`}
      aria-label="Pages"
      data-pages-pane=""
      tabIndex={-1} // where the focus waits for them (topics/Topics.tsx); kept once they are read: Chrome blurs without
    >
      <ResizeHandle panel={PANELS.split} className="-top-1" />
      <PageList key={props.desk} {...props} name />
    </section>
  );
}
