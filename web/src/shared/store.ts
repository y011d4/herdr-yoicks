/**
 * store.ts — the app's shared state: the last State, the WebSocket link, what is on screen (`view`), the done panes seen
 * on this phone, and the Desk chat on show with its topics. Plain module state, mutated in place (`store.view` is never
 * replaced); emit() tells subscribers something changed.
 */
import { markSeen } from './dashboard-group.ts';
import { pruneDrafts } from './drafts.ts';
import type { SeenDone } from './dashboard-group.ts';
import { awaitingReply, splitThread, topicItems, type Awaiting, type TimelineItem, type Topics } from '../transcript.ts';
import type { AgentStatus, AppState, PaneNode, WorkspaceNode } from '../types.ts';

const STORAGE_SEEN = 'herdr_seen_done'; // done panes already opened on this phone (SeenDone)
export const STORAGE_DESK = 'herdr_home'; // the orchestrator whose Desk was opened last

export interface View {
  /** what #screen shows */
  screen: 'loading' | 'token' | 'pane';
  /** the pane on screen (a pane view or a Desk), else null */
  activePaneId: string | null;
  /** the pane on screen is an orchestrator's Desk (#/desk/<name>) */
  deskMode: boolean;
  paneViewMode: 'terminal' | 'chat';
  /** the screen under an overlay (a pane's drawer, Settings): the Desk it was opened from, else #/desk (the
   *  default Desk) */
  paneBackRoute: string;
  /** the overlay was opened on top of that screen's history entry here (its close goes back to it) */
  paneOverBase: boolean;
  /** Settings is open: the pane on show (a Desk's) is out of sight under it */
  settingsOpen: boolean;
}

/** The topic a Desk's chat is filtered to (null: the whole chat); in memory only, so a reload shows it all again. */
interface ShownTopic { desk: string; slug: string }

export const store: { appState: AppState | null; wsConnected: boolean; view: View; seenDone: SeenDone; topic: ShownTopic | null } = {
  appState: null,
  wsConnected: false,
  view: { screen: 'loading', activePaneId: null, deskMode: false, paneViewMode: 'terminal', paneBackRoute: '#/desk', paneOverBase: false, settingsOpen: false },
  seenDone: (() => {
    // a stored value that is no object (a number, an array) would break markSeen's `in`
    try { const v = JSON.parse(localStorage.getItem(STORAGE_SEEN) ?? '{}'); return v?.constructor === Object ? v : {}; } catch { return {}; }
  })(),
  topic: null,
};

const listeners = new Set<() => void>();

export function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

export function emit(): void {
  for (const fn of listeners) fn();
}

/** A new State (null: signed out), with an emit(); the shell's onStateUpdate (app/App.tsx) stays its caller's job. */
export function setAppState(state: AppState | null): void {
  store.appState = state;
  if (state) pruneDrafts(state);
  emit();
}

/** The orchestrator whose Desk was opened last on this phone. */
export function lastDesk(): string | null {
  try { return localStorage.getItem(STORAGE_DESK); } catch { return null; }
}

/** A running Desk (paneId hl:<name>) as a pane, the only place one is made: it has no herdr pane, but findPane and
 *  markPaneSeen take it like one. Never in appState.workspaces: the lists of agents go by those, and a Desk is no agent. */
function headlessWorkspaces(state: AppState): WorkspaceNode[] {
  return (state.orchestrators ?? []).flatMap((o) => {
    const h = o.headless;
    if (!h || !o.paneId) return [];
    const status: AgentStatus = h.status === 'stopped' || h.status === 'error' ? 'unknown' : h.status;
    const label = o.label || o.name;
    const pane: PaneNode = { paneId: o.paneId, focused: false, cwd: null, launchCwd: null, title: null, agent: { name: 'claude', displayName: label,
      status, sinceUnixMs: 0, completionSeq: h.completionSeq, stateChangeSeq: null, herdrName: null } };
    return [{ workspaceId: o.paneId, label, cwd: null, worktree: null, tabs: [{ tabId: o.paneId, label: '', panes: [pane] }] }];
  });
}

const paneWorkspaces = (state: AppState): WorkspaceNode[] => [...(state.workspaces ?? []), ...headlessWorkspaces(state)];

/** A pane of the State (a running headless orchestrator's too), with its workspace and tab. */
export function findPane(paneId: string) {
  if (!store.appState) return null;
  for (const ws of paneWorkspaces(store.appState)) {
    for (const tab of ws.tabs ?? []) {
      for (const pane of tab.panes ?? []) {
        if (pane.paneId === paneId) return { pane, ws, tab };
      }
    }
  }
  return null;
}

// ── The Desk chat on show, by topic ────────────────────────────────────────────────────────────────────

// its items (conversationItems'), published by its chat log (createChatLog with `deskName`): one Desk at a time
type DeskChat = { owner: object; desk: string; items: TimelineItem[] };
let deskChat = null as DeskChat | null;

/** Desk `desk`'s chat (`owner`, its log) shows `items` now; null: it is gone (only its own goes). */
export function setDeskChat(owner: object, chat: { desk: string; items: TimelineItem[] } | null): void {
  if (!chat && deskChat?.owner !== owner) return;
  deskChat = chat && { owner, ...chat };
  emit();
}

/** Desk `desk`'s chat items on show (conversationItems'), or null: its chat isn't on show. */
export const deskChatItems = (desk: string): TimelineItem[] | null => (deskChat?.desk === desk ? deskChat.items : null);

/** A topic of the Desk chat on show, for its list: `n` items, `last` the last one's time (null: none known). */
export interface TopicInfo { slug: string; workers: string[]; summary: string; n: number; last: number | null }

/** The Desk chat on show's topics (topicItems), `list` newest first, `none` the items in no topic; null: no chat on show.
 *  The same object while the chat doesn't change. */
interface DeskTopics extends Topics { desk: string; items: TimelineItem[]; list: TopicInfo[]; none: number; awaiting: Awaiting[] }

let topics: { chat: DeskChat | null; v: DeskTopics | null } = { chat: null, v: null };
export function deskTopics(): DeskTopics | null {
  if (topics.chat === deskChat) return topics.v;
  let v: DeskTopics | null = null;
  if (deskChat) {
    const t = topicItems(deskChat.items);
    const by = new Map<string, TopicInfo & { at: number }>();
    let none = 0;
    deskChat.items.forEach((it, at) => {
      const ts = t.of.get(it)!;
      if (!ts.length) none++;
      for (const slug of ts) {
        const x = by.get(slug) ?? { slug, workers: t.workers.get(slug) ?? [], summary: '', n: 0, last: null, at };
        by.set(slug, { ...x, n: x.n + 1, last: it.ts ?? x.last, at, summary: (it.kind === 'assistant' && splitThread(it.text).summary) || x.summary });
      }
    });
    v = { ...t, desk: deskChat.desk, items: deskChat.items, list: [...by.values()].sort((a, b) => b.at - a.at), none, awaiting: awaitingReply(deskChat.items, t.of) };
  }
  topics = { chat: deskChat, v };
  return v;
}

// the posts waiting on a reply the user dismissed on this device (Needs you's ×), by Desk, time and quote line: the newest 200
const STORAGE_DISMISSED = 'herdr_awaiting_dismissed';
let dismissed: string[] = (() => {
  try { return JSON.parse(localStorage.getItem(STORAGE_DISMISSED) ?? '[]') ?? []; } catch { return []; }
})();
const dismissKey = (desk: string, w: Awaiting): string => `${desk}\n${w.post.ts}\n${w.line}`;
const NONE: Awaiting[] = [];
let waits = { v: null as DeskTopics | null, dismissed, list: NONE };

/** Desk `desk`'s posts waiting on the user's reply (transcript.ts's awaitingReply) but those dismissed here: [] while its
 *  chat isn't on show. The same array while neither changes.
 *  ponytail: from the chat on show alone, so another Desk's count leaves them out; the bridge reading its transcript
 *  would count them everywhere */
export function awaiting(desk: string): Awaiting[] {
  const v = deskTopics();
  if (v?.desk !== desk) return NONE;
  if (waits.v !== v || waits.dismissed !== dismissed) waits = { v, dismissed, list: v.awaiting.filter((w) => !dismissed.includes(dismissKey(desk, w))) };
  return waits.list;
}

/** Takes post `w` of Desk `desk` off what waits on the user, on this device. */
export function dismissAwaiting(desk: string, w: Awaiting): void {
  dismissed = [...dismissed, dismissKey(desk, w)].slice(-200);
  try { localStorage.setItem(STORAGE_DISMISSED, JSON.stringify(dismissed)); } catch { /* memory-only */ }
  emit();
}

/** Filters Desk `desk`'s chat to topic `slug` (null: shows all of it again). */
export function setTopic(desk: string, slug: string | null): void {
  store.topic = slug ? { desk, slug } : null;
  emit();
}

/** Records a done pane as seen on this phone (see SeenDone). */
export function markPaneSeen(paneId: string): void {
  store.seenDone = markSeen(store.seenDone, store.appState ? paneWorkspaces(store.appState) : [], paneId);
  // best-effort: a storage failure must not stop the pane view from rendering
  try { localStorage.setItem(STORAGE_SEEN, JSON.stringify(store.seenDone)); } catch { /* memory-only */ }
}
