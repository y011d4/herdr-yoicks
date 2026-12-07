/**
 * store.ts — the app's shared state: the last State, the WebSocket link, what is on
 * screen (`view`) and the done panes seen on this phone. Plain module
 * state, mutated in place (`store.view` is never replaced); emit() tells subscribers
 * something changed. Also the lookups over it that more than one screen needs. And the Desk chat on show as its workers'
 * threads (deskThreads), the thread open beside it on a PC (ui/Thread.tsx) and whether that chat collapses them; and as
 * its topics (deskTopics), the one it is filtered to (store.topic: in memory, the whole chat again after a reload).
 */
import { markSeen } from './dashboard-group.ts';
import { pruneDrafts } from './drafts.ts';
import type { SeenDone } from './dashboard-group.ts';
import { parseQuote, quotedWorker, splitThread, threadItems, threadReplies, topicItems, type Replies, type Threads, type TimelineItem, type Topics } from './transcript.ts';
import type { AgentStatus, AppState, PaneNode, WorkspaceNode } from './types.ts';

const STORAGE_SEEN = 'herdr_seen_done'; // done panes already opened on this phone (SeenDone)
export const STORAGE_DESK = 'herdr_home'; // the orchestrator whose Desk was opened last
const STORAGE_COLLAPSED = 'herdr_threads_collapsed'; // '1': this device's Desk chats keep one line per worker event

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

/** The topic a Desk's chat is filtered to (ui/ChatLog.tsx; null: none, the whole chat). */
export interface ShownTopic { desk: string; slug: string }

/** A worker's thread open beside its Desk's chat (a PC's: ui/Thread.tsx): its key (transcript.ts's threadItems), the
 *  item to bring into view and outline (its index in the thread; null: its end), and a count each open bumps. */
export interface OpenThread { desk: string; key: string; at: number | null; seq: number }

export const store: { appState: AppState | null; wsConnected: boolean; view: View; seenDone: SeenDone; thread: OpenThread | null; threadsCollapsed: boolean;
  topic: ShownTopic | null } = {
  appState: null,
  wsConnected: false,
  view: { screen: 'loading', activePaneId: null, deskMode: false, paneViewMode: 'terminal', paneBackRoute: '#/desk', paneOverBase: false, settingsOpen: false },
  seenDone: (() => {
    try { return JSON.parse(localStorage.getItem(STORAGE_SEEN) ?? '{}') ?? {}; } catch { return {}; }
  })(),
  thread: null,
  threadsCollapsed: (() => { try { return localStorage.getItem(STORAGE_COLLAPSED) === '1'; } catch { return false; } })(),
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

/** A new State (null: signed out), with an emit(); the shell's onStateUpdate (ui/App.tsx) stays its caller's job. */
export function setAppState(state: AppState | null): void {
  store.appState = state;
  if (state) pruneDrafts(state);
  emit();
}

/** The orchestrator whose Desk was opened last on this phone. */
export function lastDesk(): string | null {
  try { return localStorage.getItem(STORAGE_DESK); } catch { return null; }
}

/** A running headless orchestrator (its paneId is hl:<name>) as a pane, the only place one is made:
 *  it has no herdr pane, but the views of a pane (findPane, markPaneSeen) take it like one. Never in
 *  appState.workspaces: the lists of agents (agentCards) go by those, and a Desk is no agent of one. */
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

// ── The Desk chat on show, as its workers' threads ───────────────────────────

// its items (conversationItems'), published by its chat log (ui/ChatLog.tsx's createChatLog with `threads`): one at a time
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

/** A Desk chat's threads (threadItems over the State's herdr names), and what reads them by worker. */
export interface DeskThreads extends Threads {
  desk: string;
  items: TimelineItem[];
  /** the threads each item is in (a turn cut into pieces: its pieces') */
  keysOf: Map<TimelineItem, string[]>;
  /** each worker's latest thread, by its herdr name (a name used again: its newest worker's) */
  latest: Map<string, string>;
  /** what went to a thread alone after each of its lines in the chat (threadReplies) */
  replies: Map<TimelineItem, Replies>;
}

/** The worker a thread's key is of: its herdr name. */
export const threadName = (key: string): string => key.replace(/#\d+$/, '');

let names: { state: AppState | null; v: string } = { state: null, v: '' };
let made: { chat: DeskChat | null; names: string; v: DeskThreads | null } = { chat: null, names: '', v: null };
/** The Desk chat on show as its threads (null: none on show), the same object while neither it nor the herdr names change. */
export function deskThreads(): DeskThreads | null {
  if (names.state !== store.appState) {
    names = { state: store.appState, v: (store.appState?.workspaces ?? []).flatMap((w) => w.tabs.flatMap((t) => t.panes.flatMap((p) => p.agent?.herdrName ?? []))).join(' ') };
  }
  if (made.chat === deskChat && made.names === names.v) return made.v;
  let v: DeskThreads | null = null;
  if (deskChat) {
    const split = threadItems(deskChat.items, names.v ? names.v.split(' ') : []);
    const keysOf = new Map<TimelineItem, string[]>();
    const latest = new Map<string, string>();
    const add = (it: TimelineItem, key: string): void => { if (!keysOf.get(it)?.includes(key)) keysOf.set(it, [...(keysOf.get(it) ?? []), key]); };
    for (const [key, list] of split.threads) {
      latest.set(threadName(key), key);
      // a piece cut from a turn: the turn too, as a chat showing everything draws it whole
      for (const it of list) { add(it, key); const whole = split.cutFrom.get(it); if (whole) add(whole, key); }
    }
    v = { ...split, desk: deskChat.desk, items: deskChat.items, keysOf, latest, replies: threadReplies(split) };
  }
  made = { chat: deskChat, names: names.v, v };
  return v;
}

/** Worker `name`'s thread in Desk `desk`'s chat on show: the one `item` is in, else its latest; null where it has none. */
export function threadKey(desk: string, name: string, item?: TimelineItem | null): string | null {
  const t = deskThreads();
  if (t?.desk !== desk) return null;
  return (item && t.keysOf.get(item)?.find((k) => threadName(k) === name)) || (t.latest.get(name) ?? null);
}

/** The thread a message sent to Desk `desk` (an outbox entry's text: not in its transcript yet) will be in in its chat on
 *  show, as threadItems will put it there (by its quote: its worker's latest thread, or a new one of a worker the State has),
 *  and whether the chat keeps it too; null: the chat's alone. */
export function sentThread(desk: string, text: string): { key: string; central: boolean } | null {
  const t = deskThreads();
  const q = parseQuote(text);
  const name = quotedWorker(q);
  const key = t?.desk === desk && name ? t.latest.get(name) ?? (names.v.split(' ').includes(name) ? name : null) : null;
  return key ? { key, central: !!q!.also } : null;
}

let opens = 0; // every open its own seq, a close between too (a phone's sheet shown again as it slides out)
/** Opens thread `key` of Desk `desk` beside its chat, at its item `at` (null: its end). */
export function openThread(desk: string, key: string, at: number | null = null): void {
  store.thread = { desk, key, at, seq: ++opens };
  emit();
}

export function closeThread(): void {
  if (!store.thread) return;
  store.thread = null;
  emit();
}

/** A topic of the Desk chat on show, for its list (ui/Pane.tsx's Topics): its slug, workers, latest summary, how many items
 *  it has and the last one's time (null: none known). */
export interface TopicInfo { slug: string; workers: string[]; summary: string; n: number; last: number | null }

/** The Desk chat on show's topics (transcript.ts's topicItems), its list newest first (`list`) and how many items are in
 *  none (`none`); null: no chat on show. The same object while the chat doesn't change. */
export interface DeskTopics extends Topics { desk: string; items: TimelineItem[]; list: TopicInfo[]; none: number }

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
    v = { ...t, desk: deskChat.desk, items: deskChat.items, list: [...by.values()].sort((a, b) => b.at - a.at), none };
  }
  topics = { chat: deskChat, v };
  return v;
}

/** Filters Desk `desk`'s chat to topic `slug` (null: shows all of it again). */
export function setTopic(desk: string, slug: string | null): void {
  store.topic = slug ? { desk, slug } : null;
  emit();
}

/** This device's Desk chats keep one line per worker event (`on`), else show everything. */
export function setThreadsCollapsed(on: boolean): void {
  store.threadsCollapsed = on;
  try { localStorage.setItem(STORAGE_COLLAPSED, on ? '1' : '0'); } catch { /* memory-only */ }
  emit();
}

/** Records a done pane as seen on this phone (see SeenDone). */
export function markPaneSeen(paneId: string): void {
  store.seenDone = markSeen(store.seenDone, store.appState ? paneWorkspaces(store.appState) : [], paneId);
  // best-effort: a storage failure must not stop the pane view from rendering
  try { localStorage.setItem(STORAGE_SEEN, JSON.stringify(store.seenDone)); } catch { /* memory-only */ }
}
