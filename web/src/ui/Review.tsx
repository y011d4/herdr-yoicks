/**
 * ui/Review.tsx — a diff review in crit (github.com/tomasz-tomczyk/crit), when the PC has it (the State's `crit`): an
 * agent's (its row's menu, its drawer's ⋮: its checkout's uncommitted changes and its branch against its base), or a
 * PR's on a Home's to-do list (its item's menu: in a checkout of its repo open in herdr). POST /api/crit starts crit on
 * the PC, or gives back the one running for the same, and sets the cookie its page needs; the page is crit's own, in an
 * iframe under /crit/<id>/ (its comments, Finish Review). A sheet as the Rules' (ui/sheet.ts: Back closes it), the whole
 * screen. Closing it leaves the review running a while (the bridge stops one no page has looked at for 15 minutes), so
 * opening it again comes back to it; Finish Review ends it.
 */
import { Loader, Modal, Text } from '@mantine/core';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { apiPost } from '../api.ts';
import { findPane } from '../store.ts';
import { linkLabel } from '../todos.ts';
import type { AppState } from '../types.ts';
import { historySheet, useSheetEscape } from './sheet.ts';

/** What a review is of: an agent's pane, or a PR on a Home's to-do list. */
export type ReviewTarget = { paneId: string } | { home: string; url: string };

const sheet = historySheet('reviewSheet');

/** Opens the review of `target`. */
export const openReview = (target: ReviewTarget): void => sheet.open(JSON.stringify(target));
/** Closes the sheet (its history entry taken back off, the focus given back); the review runs on a while. */
export const closeReview = (): void => sheet.close();

/** Whether a pane's agent can be reviewed: crit is on the PC and its workspace is a git checkout. */
export const canReview = (state: AppState | null, paneId: string): boolean =>
  !!state?.crit && !!state.workspaces.find((ws) => ws.tabs.some((t) => t.panes.some((p) => p.paneId === paneId)))?.worktree;

/** Whether a to-do item's link is a PR crit can review: a github.com one, on a PC with crit. */
export const canReviewPR = (state: AppState | null, url: string | null): boolean =>
  !!state?.crit && !!url && /^https:\/\/github\.com\/[^/]+\/[^/]+\/pull\/[1-9]\d*(?:[/?#]|$)/.test(url);

function title(t: ReviewTarget): string {
  if ('url' in t) return linkLabel(t.url) ?? t.url;
  const agent = findPane(t.paneId)?.pane.agent;
  return agent?.herdrName || agent?.displayName || agent?.name || t.paneId;
}

export function ReviewSheet() {
  const open = useSyncExternalStore(sheet.subscribe, sheet.get);
  return open ? <Sheet key={open.mark} target={JSON.parse(open.name) as ReviewTarget} /> : null;
}

function Sheet({ target }: { target: ReviewTarget }) {
  const [page, setPage] = useState<{ path?: string; error?: string }>({});
  useEffect(() => {
    let gone = false;
    apiPost<{ path: string }>('/api/crit', target).then(
      (r) => { if (!gone) setPage({ path: r.path }); },
      (err: Error) => { if (!gone) setPage({ error: err.message }); });
    return () => { gone = true; };
  }, []);
  useSheetEscape(closeReview); // a key in crit's page is crit's (the iframe's document)
  const name = title(target);
  return (
    <Modal opened onClose={closeReview} closeOnEscape={false} title={`Review · ${name}`} fullScreen lockScroll={false}
      transitionProps={{ transition: 'slide-up', duration: 200 }} closeButtonProps={{ 'aria-label': 'Close', id: 'btn-review-close' }}
      classNames={{ content: 'settings-sheet review-sheet flex flex-col', header: 'settings-sheet-head', title: 'settings-sheet-title',
        body: 'settings-sheet-body flex min-h-0 flex-1 flex-col' }}>
      {/* where the focus starts: not ✕ (its ring would show) */}
      <div className="settings-sheet-start" tabIndex={-1} data-autofocus></div>
      {page.path ? <iframe src={page.path} title={`crit: ${name}`} className="min-h-0 w-full flex-1 border-0" data-review-frame />
        : (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center" data-review-state={page.error ? 'error' : 'starting'}>
            {page.error ? <Text c="blocked" fz={14}>{page.error}</Text> : <><Loader size="sm" /><Text c="dimmed" fz={14}>Starting crit on the PC…</Text></>}
          </div>
        )}
    </Modal>
  );
}
