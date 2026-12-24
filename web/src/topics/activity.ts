/**
 * topics/activity.ts — a Desk's activity log (internal/activity/activity.go), as the topics list reads it: its newest events,
 * read again whenever the State's `activity.last` changes (one read at a time: a change meanwhile reads once more after
 * it, so a burst of events is no burst of reads); each topic's newest event (`topicNews`, pure); and the user's look at
 * them (`markSeen`: the bridge's one mark per Desk, for every device).
 */
import { useEffect, useSyncExternalStore } from 'react';
import { apiGet, apiPost } from '../shared/api.ts';
import { store, subscribe as subscribeStore } from '../shared/store.ts';
import type { ActivityEvent, ActivityResponse } from '../types.ts';

let log: { desk: string; events: ActivityEvent[] } | null = null;
let wanted = ''; // the Desk last asked for
let again = false; // asked for while a read was on its way: read once more
let busy = false;
const listeners = new Set<() => void>();
const subscribeLog = (fn: () => void): (() => void) => {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
};

const markOf = (desk: string) => store.appState?.orchestrators.find((o) => o.name === desk)?.activity;
const url = (desk: string): string => `/api/orchestrators/${encodeURIComponent(desk)}/activity`;

/** Reads Desk `desk`'s newest events; a read that fails keeps what there was (the next change of `last` or the link back
 *  reads again). ponytail: the newest page only (the bridge's 100), so a topic whose only news is older shows none. */
export async function readActivity(desk: string): Promise<void> {
  wanted = desk;
  again = true;
  if (busy) return;
  busy = true;
  while (again) {
    again = false;
    const d = wanted;
    const page = await apiGet<ActivityResponse>(url(d)).catch(() => null);
    if (again && wanted !== d) continue; // another Desk asked for meanwhile
    if (page) {
      log = { desk: d, events: page.events ?? [] };
      for (const fn of listeners) fn();
    }
  }
  busy = false;
}

const NONE: ActivityEvent[] = [];

/** Desk `desk`'s events (newest first) and the user's last look at them (`seen`: an event's id, 0 for none yet). Read as
 *  it mounts, whenever its `last` changes and as the link comes back. */
export function useActivity(desk: string): { events: ActivityEvent[]; seen: number } {
  const last = useSyncExternalStore(subscribeStore, () => markOf(desk)?.last ?? 0);
  const seen = useSyncExternalStore(subscribeStore, () => markOf(desk)?.seen ?? 0);
  const up = useSyncExternalStore(subscribeStore, () => store.wsConnected);
  useEffect(() => {
    void readActivity(desk);
  }, [desk, last, up]);
  const l = useSyncExternalStore(subscribeLog, () => log);
  return { events: l?.desk === desk ? l.events : NONE, seen };
}

/** The user has looked at Desk `desk`'s events, up to the newest read. */
export function markSeen(desk: string): void {
  const newest = log?.desk === desk ? (log.events[0]?.id ?? 0) : 0;
  if (newest > (markOf(desk)?.seen ?? 0)) apiPost(`${url(desk)}/seen`, { id: newest }).catch(() => {});
}

// what the user did themselves (an answer, a to-do item ticked off, dismissed or snoozed): nothing that moved while away
const OWN = new Set<string>(['worker_answered', 'todo_done', 'todo_dismissed', 'todo_snoozed']);

/** Each of `topics`' newest event among `events` (newest first), by slug: the event's topic, which the bridge gives (its
 *  worker's then: a worker may be in several of `topics`), else, its worker in no topic line the bridge read, the first of
 *  `topics` that has it. */
export function topicNews(
  events: ActivityEvent[],
  topics: { slug: string; workers: string[] }[],
): Map<string, ActivityEvent> {
  const news = new Map<string, ActivityEvent>();
  for (const ev of events) {
    if (OWN.has(ev.kind)) continue;
    const slug = ev.topic
      ? topics.find((x) => x.slug === ev.topic)?.slug
      : ev.agent
        ? topics.find((x) => x.workers.includes(ev.agent!))?.slug
        : undefined;
    if (slug && !news.has(slug)) news.set(slug, ev);
  }
  return news;
}
