/**
 * activity.ts — a Desk's Recent activity (ui/Activity.tsx), over the bridge's log of it (activity.go): its events, read
 * for the Desk on show (`useActivity`) and read again whenever the State's `activity.last` changes (one read at a time: a
 * change meanwhile reads once more after it, so a burst of events is no burst of reads), older ones on demand
 * (`readOlder`); and what a row says (`activityParts`, pure) and shows (`activityLook`). Also whether a PC's right pane is
 * folded to its strip (this device's choice; none made yet: by the window's width, FOLD_QUERY).
 */
import { useEffect, useRef, useSyncExternalStore } from 'react';
import { apiGet } from './api.ts';
import { store, subscribe as subscribeStore } from './store.ts';
import { whenLabel } from './todos.ts';
import type { ActivityEvent, ActivityMark, ActivityResponse, AppState } from './types.ts';

/** The user has looked at a Desk's list once it has been in view this long, the window focused (POST …/activity/seen). */
export const SEEN_AFTER = 2000;
/** Below this width a PC's pane starts folded: the chat beside it would keep less than 520px (the Desk's column at 300px). */
export const FOLD_QUERY = '(min-width: 1210px)';

interface Log { desk: string; last: number; events: ActivityEvent[]; more: boolean; failed: boolean }
let log: Log | null = null;
let wanted = ''; // the Desk last asked for
let again = false; // asked for while a read was on its way: read once more
let busy = false;
const listeners = new Set<() => void>();
const changed = (): void => { for (const fn of listeners) fn(); };
const subscribeLog = (fn: () => void): (() => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; };

const markOf = (desk: string): ActivityMark | null => store.appState?.orchestrators.find((o) => o.name === desk)?.activity ?? null;
const url = (desk: string): string => `/api/orchestrators/${encodeURIComponent(desk)}/activity`;

/** Reads Desk `desk`'s newest events, the older ones read before kept below them where they follow on; a read that
 *  fails keeps what there was (the next change of `last`, the list shown again or the link back reads again). */
export async function readActivity(desk: string): Promise<void> {
  wanted = desk;
  again = true;
  if (busy) return;
  busy = true;
  while (again) {
    again = false;
    const d = wanted;
    const last = markOf(d)?.last ?? 0;
    const page = await apiGet<ActivityResponse>(url(d)).catch(() => null);
    if (again && wanted !== d) continue; // another Desk asked for meanwhile
    const old = log?.desk === d ? log : null;
    if (!page) log = { desk: d, last, events: old?.events ?? [], more: !!old?.more, failed: !old || old.failed }; // (failed: nothing read yet)
    else {
      const events = page.events ?? [];
      const oldest = events.at(-1)?.id ?? 0;
      // the older ones read before, where there are older ones still (a page that is all of it has none: the bridge
      // dropped them) and none is missing between them and this page (no more than a page came since)
      const kept = page.more && old?.events.some((e) => e.id === oldest - 1) ? old.events.filter((e) => e.id < oldest) : [];
      log = { desk: d, last, events: [...events, ...kept], more: kept.length ? old!.more : !!page.more, failed: false };
    }
    changed();
  }
  busy = false;
}

/** Reads Desk `desk`'s events older than those read (its list's Earlier). */
export async function readOlder(desk: string): Promise<void> {
  const before = log?.desk === desk ? log.events.at(-1)?.id : undefined;
  if (!before) return;
  const page = await apiGet<ActivityResponse>(`${url(desk)}?before=${before}`).catch(() => null);
  if (!page || log?.desk !== desk || log.events.at(-1)?.id !== before) return; // read afresh meanwhile
  log = { ...log, events: [...log.events, ...(page.events ?? [])], more: !!page.more };
  changed();
}

/** Desk `desk`'s events (newest first) and where its log is (`state`'s mark: the State its caller draws, a phone's column
 *  the one it holds while a finger is down); null: none on show. Read as it mounts, whenever its `last` changes or the link
 *  comes back, and as its list comes into view (`shown`: a schedule's quiet runs are counted in place, `last` as it was). */
export function useActivity(desk: string | null, shown: boolean, state: AppState | null): { events: ActivityEvent[]; more: boolean; failed: boolean; mark: ActivityMark | null } {
  const mark = (desk && state?.orchestrators.find((o) => o.name === desk)?.activity) || null;
  const last = mark?.last ?? 0;
  const up = useSyncExternalStore(subscribeStore, () => store.wsConnected);
  useEffect(() => { if (desk) void readActivity(desk); }, [desk, last, up]);
  const was = useRef(shown);
  useEffect(() => { if (desk && shown && !was.current) void readActivity(desk); was.current = shown; }, [desk, shown]);
  const l = useSyncExternalStore(subscribeLog, () => log);
  return l?.desk === desk ? { events: l.events, more: l.more, failed: l.failed, mark } : { events: [], more: false, failed: false, mark };
}

/** How many of a Desk's events came after the user's look at `seen` (an event's id), a schedule's quiet runs not
 *  counted: "" for none, "N+" where older ones not read yet may be new too. */
export function newSince(act: { events: ActivityEvent[]; more: boolean }, seen: number): string {
  const n = seen ? act.events.filter((e) => e.id > seen && e.kind !== 'schedule_quiet').length : 0;
  return n ? `${n}${act.more && act.events.at(-1)!.id > seen + 1 ? '+' : ''}` : '';
}

// ── a PC's right pane folded to its strip ──

const STORAGE_FOLDED = 'herdr_activity_folded'; // '1' folded, '0' open: this device's choice
let folded: boolean | null = (() => { try { const v = localStorage.getItem(STORAGE_FOLDED); return v === null ? null : v === '1'; } catch { return null; } })();

/** This device's choice (null: none made yet). */
export const useFolded = (): boolean | null => useSyncExternalStore(subscribeLog, () => folded);

/** Folds it (`on`) or opens it, this device's choice; null: none (by the window again). */
export function setFolded(on: boolean | null): void {
  if (folded === on) return;
  folded = on;
  try {
    if (on === null) localStorage.removeItem(STORAGE_FOLDED);
    else localStorage.setItem(STORAGE_FOLDED, on ? '1' : '0');
  } catch { /* memory-only */ }
  changed();
}

// ── a row ──

/** A piece of a row's words: a worker's name (a button that opens it), a word in bold, or a dim aside. */
export interface Part { text: string; worker?: boolean; strong?: boolean; dim?: boolean }

const pad = (n: number): string => String(n).padStart(2, '0');
/** `t` (ms) as HH:MM, local time. */
export const clock = (t: number): string => { const d = new Date(t); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };

/** What event `ev` says, in pieces. */
export function activityParts(ev: ActivityEvent): Part[] {
  const w = (name: string | null): Part[] => (name ? [{ text: name, worker: true }] : []);
  const aside = (s: string | null | undefined): Part[] => (s ? [{ text: ` · ${s}`, dim: true }] : []);
  const bold = (s: string | null | undefined): Part[] => (s ? [{ text: ' → ' }, { text: s, strong: true }] : []);
  const item = (head: string): Part[] => [{ text: `${head}: ${ev.text}` }, ...(ev.agent ? [{ text: ' · ', dim: true }, ...w(ev.agent)] : [])];
  switch (ev.kind) {
    case 'deployed': return [{ text: 'Deployed ' }, { text: `BUILD ${ev.text}`, strong: true }, ...aside(ev.detail)];
    case 'restarted': return [{ text: 'Restarted · ' }, { text: `BUILD ${ev.text}` }, ...aside(ev.detail)];
    case 'worker_started': return [...w(ev.agent), { text: ' started' }, ...aside(ev.text)];
    case 'worker_status': {
      const said: Record<string, string> = { done: ' finished', idle: ' is idle', blocked: ' is blocked' };
      return [...w(ev.agent), { text: said[ev.text] ?? ` is ${ev.text}` }, ...aside(ev.detail)];
    }
    case 'worker_ended': return [...w(ev.agent), { text: ' ended' }];
    case 'worker_answered': return [{ text: 'You answered ' }, ...(ev.agent ? w(ev.agent) : [{ text: 'an agent' }]), { text: ev.text ? `: ${ev.text}` : '' }, ...bold(ev.detail)];
    case 'worktree_removed': return ev.agent ? [...w(ev.agent), { text: "'s worktree removed" }, ...aside(ev.text)] : [{ text: 'Worktree removed' }, ...aside(ev.text)];
    case 'report': {
      const names = ev.detail ? ev.detail.split(', ') : ev.agent ? [ev.agent] : [];
      return [...names.flatMap((n, i) => [...(i ? [{ text: ', ' }] : []), ...w(n)]), { text: names.length ? ` ${ev.text}` : ev.text }];
    }
    case 'todo_added': return item('To-do added');
    case 'todo_cleared': return item('The Desk ticked off');
    case 'todo_done': return item('You ticked off');
    case 'todo_dismissed': return item('You dismissed');
    case 'todo_snoozed': return [...item('You snoozed'), ...aside(ev.due ? `to ${whenLabel(ev.due)}` : null)];
    case 'pr_merged': return item('PR merged, its to-do taken off');
    case 'pr_closed': return item('PR closed unmerged, its to-do taken off');
    case 'schedule_woke': return [{ text: `${ev.text} woke the Desk` }, ...aside(ev.detail)];
    case 'schedule_quiet': return [{ text: ev.count > 1 && ev.since ? `${ev.text} ran ${ev.count}× since ${clock(ev.since)}: nothing new` : `${ev.text} ran: nothing new` }];
    case 'schedule_failed': return [{ text: `${ev.text} failed` }, ...aside(ev.detail)];
    case 'question_asked': return [{ text: `The Desk asked: ${ev.text}` }];
    case 'question_answered': return [{ text: `You answered the Desk: ${ev.text}` }, ...bold(ev.detail)];
    case 'question_deferred': return [{ text: `You put off the Desk's question: ${ev.text}` }];
    case 'question_dismissed': return [{ text: `You dismissed the Desk's question: ${ev.text}` }];
    default: return [{ text: `${String(ev.kind).replace(/_/g, ' ')}: ${ev.text}` }]; // a kind from a newer bridge
  }
}

/** A row's icon (ui/Activity.tsx's ICONS) and its color: a status's (done, blocked, idle), the accent's for what began
 *  or went out (a start, a PR, a deploy, a wake-up), else dim. */
export type ActivityIcon = 'pr' | 'merged' | 'deploy' | 'done' | 'blocked' | 'started' | 'ended' | 'clock' | 'todo' | 'ticked' | 'dismissed' | 'snoozed' | 'asked' | 'answered';
export type ActivityColor = 'done' | 'blocked' | 'idle' | 'accent' | 'dim';
const LOOK: Record<string, [ActivityIcon, ActivityColor]> = {
  deployed: ['deploy', 'accent'], restarted: ['deploy', 'dim'], worker_started: ['started', 'accent'],
  worker_ended: ['ended', 'idle'], worktree_removed: ['ended', 'idle'], worker_answered: ['answered', 'done'], question_answered: ['answered', 'done'],
  todo_added: ['todo', 'dim'], todo_cleared: ['ticked', 'done'], todo_done: ['ticked', 'done'], todo_dismissed: ['dismissed', 'dim'],
  question_dismissed: ['dismissed', 'dim'], todo_snoozed: ['snoozed', 'dim'], question_deferred: ['snoozed', 'dim'], pr_merged: ['merged', 'done'],
  pr_closed: ['pr', 'dim'], schedule_woke: ['clock', 'accent'], schedule_failed: ['blocked', 'blocked'], question_asked: ['asked', 'dim'],
};
export function activityLook(ev: ActivityEvent): [ActivityIcon, ActivityColor] {
  if (ev.kind === 'worker_status') return ev.text === 'blocked' ? ['blocked', 'blocked'] : ['done', ev.text === 'done' ? 'done' : 'idle'];
  if (ev.kind === 'report') return ev.url ? ['pr', 'accent'] : ['asked', 'dim'];
  return LOOK[ev.kind] ?? ['clock', 'dim'];
}
