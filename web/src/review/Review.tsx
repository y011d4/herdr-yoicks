/**
 * review/Review.tsx — a diff review in crit (github.com/tomasz-tomczyk/crit), when the PC has it (the State's `crit`): an
 * agent's (its row's menu or sheet, its drawer's ⋮) or a PR's on a Desk's to-do list (its item's menu). It opens in a tab of its
 * own, beside the app (a review is read while doing other things): POST /api/crit starts crit on the PC, or gives back the
 * one running, with a one-time link the tab trades for its cookie (an installed app's tab may be the browser's, with
 * another cookie jar). The State's `critReviews` says which run: the row and the item say so (ReviewMark), and their menus
 * have Open review and Stop review. At Finish Review the bridge sends the comments to the agent (a PR's: its worker, else
 * its Desk); one no one could take shows on its Desk (chat/DeskBar.tsx's HeadlessWarnings), to copy or dismiss.
 */
import { Badge } from '@mantine/core';
import { apiDelete, apiPost } from '../shared/api.ts';
import { showToast } from '../shared/notify.ts';
import type { AppState, CritReview } from '../types.ts';

/** What a review is of: an agent's pane, or a PR on a Desk's to-do list. */
type ReviewTarget = { paneId: string } | { desk: string; url: string };

/** A github.com PR's own url (no /files, ?…, #…), as the bridge keeps it; null for any other link. */
export const prUrl = (url: string | null): string | null =>
  url?.match(/^(https:\/\/github\.com\/[^/]+\/[^/]+\/pull\/[1-9]\d*)(?:[/?#]|$)/)?.[1] ?? null;

/** Whether a pane's agent can be reviewed: crit is on the PC and its workspace is a git checkout. */
export const canReview = (state: AppState | null, paneId: string): boolean =>
  !!state?.crit &&
  !!state.workspaces.find((ws) => ws.tabs.some((t) => t.panes.some((p) => p.paneId === paneId)))?.worktree;

/** Whether a to-do item's link is a PR crit can review: a github.com one, on a PC with crit. */
export const canReviewPR = (state: AppState | null, url: string | null): boolean => !!state?.crit && !!prUrl(url);

/** The review of `target` running, or null. */
export const runningReview = (state: AppState | null, target: ReviewTarget): CritReview | null =>
  state?.critReviews?.find(
    (r) =>
      r.undelivered === null &&
      ('paneId' in target
        ? r.paneId === target.paneId
        : r.desk === target.desk && r.url !== null && r.url === prUrl(target.url)),
  ) ?? null;

/** The reviews of a Desk no one could take. */
export const undelivered = (state: AppState | null, desk: string): CritReview[] =>
  state?.critReviews?.filter((r) => r.undelivered !== null && r.desk === desk) ?? [];

/** Opens the review of `target` in a tab of its own (crit started on the PC, or the one running). */
export async function openReview(target: ReviewTarget): Promise<void> {
  // the tab now, in the tap: one opened after the wait would be a blocked pop-up
  const tab = window.open('', '_blank');
  try {
    tab!.opener = null; // its page is crit's: no way back into this one
    tab!.document.title = 'Review';
    tab!.document.body.textContent = 'Starting crit on the PC…';
  } catch {
    /* none, or not ours to write */
  }
  try {
    const r = await apiPost<{ open: string }>('/api/crit', target);
    if (tab && !tab.closed) tab.location.replace(r.open);
    else if (!window.open(r.open, '_blank'))
      showToast('The review is ready', 'Allow pop-ups for this page, or use its Open review');
  } catch (err) {
    tab?.close();
    showToast('Review diff failed', (err as Error).message);
  }
}

/** Stops a review running (nothing is sent: it wasn't finished), or dismisses one no one took. */
export async function stopReview(id: string): Promise<void> {
  try {
    await apiDelete(`/api/crit/${encodeURIComponent(id)}`);
  } catch (err) {
    if ((err as { status?: number }).status !== 404) showToast('Could not stop the review', (err as Error).message); // 404: it ended meanwhile
  }
}

/** That a review is open in crit: on an agent's row and a to-do item. */
export const ReviewMark = () => (
  <Badge size="xs" variant="light" color="accent" className="shrink-0" data-review-open>
    review open
  </Badge>
);
