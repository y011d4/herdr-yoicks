/**
 * store.ts — the app's shared state: the last State, the WebSocket link, what is on screen (`view`), the done panes seen
 * on this phone, and the Desk chat on show with its topics. Plain module state, mutated in place (`store.view` is never
 * replaced); emit() tells subscribers something changed.
 */

import { useSyncExternalStore } from 'react';
import { conversationItems } from '../transcript/conversation.ts';
import { splitThread } from '../transcript/posts.ts';
import { type Topics, topicFamily, topicItems, underParents } from '../transcript/topics.ts';
import type { TimelineItem } from '../transcript.ts';
import type {
  AgentStatus,
  AppState,
  DeskTopic,
  OrchestratorView,
  PaneNode,
  TopicPostsResponse,
  TopicsResponse,
  WorkspaceNode,
} from '../types.ts';
import { apiGet } from './api.ts';
import type { SeenDone } from './dashboard-group.ts';
import { markSeen } from './dashboard-group.ts';
import { pruneDrafts } from './drafts.ts';
import { stored } from './storage.ts';
import { colorTopics } from './topic-colors.ts';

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

/** The topic a Desk's chat is filtered to, its branches' posts with its own (topicFamily); null: the whole chat. In memory only,
 *  so a reload shows it all again. */
interface ShownTopic {
  desk: string;
  slug: string;
}

export const store: {
  appState: AppState | null;
  wsConnected: boolean;
  wsOpens: number;
  view: View;
  seenDone: SeenDone;
  topic: ShownTopic | null;
} = {
  appState: null,
  wsConnected: false,
  wsOpens: 0, // the sockets opened so far (ws.ts): which one a State came on
  view: {
    screen: 'loading',
    activePaneId: null,
    deskMode: false,
    paneViewMode: 'terminal',
    paneBackRoute: '#/desk',
    paneOverBase: false,
    settingsOpen: false,
  },
  seenDone: stored(STORAGE_SEEN, {}),
  topic: null,
};

const listeners = new Set<() => void>();

export function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

export function emit(): void {
  for (const fn of listeners) fn();
}

/** What `get` reads of this state (or of a module's that calls emit()), in a component, drawn again as that changes. */
export const useStore = <T>(get: () => T): T => useSyncExternalStore(subscribe, get);
export const useAppState = (): AppState | null => useStore(() => store.appState);

/** A new State (null: signed out), with an emit(); the shell's onStateUpdate (app/routing.tsx) stays its caller's job. */
export function setAppState(state: AppState | null): void {
  store.appState = state;
  if (state) pruneDrafts(state);
  emit();
}

/** The orchestrator whose Desk was opened last on this phone. */
export function lastDesk(): string | null {
  try {
    return localStorage.getItem(STORAGE_DESK);
  } catch {
    return null;
  }
}

/** Orchestrator `name` of the State (or of `state`, one held or drawn). */
export const deskNamed = (name: string | null, state = store.appState): OrchestratorView | undefined =>
  state?.orchestrators?.find((o) => o.name === name);

/** A running Desk (paneId hl:<name>) as a pane, the only place one is made: it has no herdr pane, but findPane and
 *  markPaneSeen take it like one. Never in appState.workspaces: the lists of agents go by those, and a Desk is no agent. */
function headlessWorkspaces(state: AppState): WorkspaceNode[] {
  return (state.orchestrators ?? []).flatMap((o) => {
    const h = o.headless;
    if (!h || !o.paneId) return [];
    const status: AgentStatus = h.status === 'stopped' || h.status === 'error' ? 'unknown' : h.status;
    const label = o.label || o.name;
    const pane: PaneNode = {
      paneId: o.paneId,
      focused: false,
      cwd: null,
      launchCwd: null,
      title: null,
      agent: {
        name: 'claude',
        displayName: label,
        status,
        sinceUnixMs: 0,
        completionSeq: h.completionSeq,
        stateChangeSeq: null,
        herdrName: null,
      },
    };
    return [
      {
        workspaceId: o.paneId,
        label,
        cwd: null,
        worktree: null,
        tabs: [{ tabId: o.paneId, label: '', panes: [pane] }],
      },
    ];
  });
}

const paneWorkspaces = (state: AppState): WorkspaceNode[] => [
  ...(state.workspaces ?? []),
  ...headlessWorkspaces(state),
];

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
  deskTopics(); // its topics' colors given before anything draws them
  readPosts(); // a topic that came under the one on show just now: its older posts too
  emit();
}

/** Desk `desk`'s chat items on show (conversationItems'), or null: its chat isn't on show. */
export const deskChatItems = (desk: string): TimelineItem[] | null => (deskChat?.desk === desk ? deskChat.items : null);

/** A topic of the Desk chat on show, for its list: `n` items, `last` the last one's time (null: none known). */
export interface TopicInfo {
  slug: string;
  workers: string[];
  summary: string;
  n: number;
  last: number | null;
  /** the topic of the list it shows under, a topic with none itself (underParents) */
  parent?: string;
}

/** The Desk chat on show's topics (topicItems), `list` newest first, `none` the items in no topic; null: no chat on show.
 *  `list` has those of its whole transcript too (`whole`), older than its tail: after the tail's, each with its last
 *  summary, time, workers and parent as the bridge read them (the tail's summary and parent too, where its posts give none). The same object while neither changes. Each of the tail's gets its
 *  color as it first comes (topic-colors.ts's colorTopics); an older one has its hash's meanwhile. */
interface DeskTopics extends Topics {
  desk: string;
  items: TimelineItem[];
  list: TopicInfo[];
  none: number;
}

let topics: { chat: DeskChat | null; whole: Whole | null; v: DeskTopics | null } = { chat: null, whole: null, v: null };
export function deskTopics(): DeskTopics | null {
  if (topics.chat === deskChat && topics.whole === whole) return topics.v;
  let v: DeskTopics | null = null;
  if (deskChat) {
    const t = topicItems(deskChat.items);
    const by = new Map<string, TopicInfo & { at: number }>();
    let none = 0;
    deskChat.items.forEach((it, at) => {
      const ts = t.of.get(it)!;
      if (!ts.length) none++;
      const tag = it.kind === 'assistant' ? splitThread(it.text) : null;
      for (const slug of ts) {
        const x = by.get(slug) ?? { slug, workers: t.workers.get(slug) ?? [], summary: '', n: 0, last: null, at };
        by.set(slug, {
          ...x,
          n: x.n + 1,
          last: it.ts ?? x.last,
          at,
          summary: tag?.summary || x.summary,
          parent: tag?.parent ?? x.parent,
        });
      }
    });
    const read = whole?.desk === deskChat.desk ? whole.topics : [];
    const older = read.filter((x) => !by.has(x.slug));
    const known = new Map(read.map((x) => [x.slug, x]));
    colorTopics([...by.keys()]); // in the order they came; an older one keeps its hash's, the colors kept being the chats'
    // its workers the tail's alone: one the tail puts under no topic opens the latest of the older ones (nav.ts's openWorker)
    const tail = [...by.values()]
      .sort((a, b) => b.at - a.at)
      .map((x) => {
        const r = known.get(x.slug);
        return { ...x, summary: x.summary || (r?.summary ?? ''), parent: x.parent ?? r?.parent };
      });
    const rest = older.map((x) => ({ ...x, n: 0 })).sort((a, b) => (b.last ?? 0) - (a.last ?? 0));
    v = { ...t, desk: deskChat.desk, items: deskChat.items, list: underParents([...tail, ...rest]), none };
  }
  topics = { chat: deskChat, whole, v };
  return v;
}

// ── A Desk's topics from its whole transcript (the bridge's), its chat having only the tail ──────────────────

type Whole = { desk: string; topics: DeskTopic[] };
let whole = null as Whole | null;
// the posts of the topic on show and its branches the bridge read (conversationItems'), in the order they were posted, and
// what they were last asked for by (a read that failed: '')
let posts = null as { desk: string; slug: string; items: TimelineItem[] } | null;
let asked = '';
/** The one topic of each post the bridge read (olderPosts'): no chip on it (chat/Workers.tsx's ThreadHead), as its run
 *  names it. */
export const bridgePosts = new WeakMap<TimelineItem, string>();
// the latest read of the topics (`lists`) and of the posts (`reads`): an earlier one's answer coming later is dropped
let lists = 0;
let reads = 0;
let listing = null as { desk: string; done: Promise<void> } | null; // the read of the topics on its way
const topicsUrl = (desk: string): string => `/api/orchestrators/${encodeURIComponent(desk)}/topics`;

/** Reads Desk `desk`'s topics from its whole transcript (GET …/topics): as its chat log (re)loads (an open, a reconnect,
 *  a Clear's new session), so the posts of the topic on show are read again too. A read that fails keeps what there was. */
export function readDeskTopics(desk: string): void {
  const n = ++lists;
  reads++; // one on its way read the transcript as it was (a Clear's old one)
  asked = '';
  const done: Promise<void> = apiGet<TopicsResponse>(topicsUrl(desk))
    .then(
      (r) => {
        if (n !== lists || (deskChat && deskChat.desk !== desk)) return; // another Desk's chat shows now: its own read is on its way
        whole = { desk, topics: r.topics ?? [] };
        // the posts read stay until read again (no jump), but for a topic it no longer has (a Clear's new session)
        if (posts && (posts.desk !== desk || !inWhole(posts.slug))) posts = null;
        readPosts(true);
        emit();
      },
      () => {},
    )
    .finally(() => {
      if (listing?.done === done) listing = null;
    });
  listing = { desk, done };
}

/** The read of Desk `desk`'s topics on its way (readDeskTopics'), settled once it is in or failed; null: none is. */
export const deskTopicsRead = (desk: string): Promise<void> | null => (listing?.desk === desk ? listing.done : null);

const inWhole = (slug: string): boolean => !!whole?.topics.some((x) => x.slug === slug);

// the posts of the topic on show and its branches, those the bridge has (GET …/topics/:slug[,:slug…]), in one read: once,
// again as a branch comes or goes (`again`: anew); of several on their way, the last one's are taken. A topic the bridge has
// nothing of: none, at once
function readPosts(again = false): void {
  const t = store.topic;
  if (!t || whole?.desk !== t.desk || deskChat?.desk !== t.desk) return; // (its chat gone: nothing to show them in)
  const slugs = topicFamily(t.slug, deskTopics()?.list ?? []).filter(inWhole);
  // sorted: the list's order changes with each post
  const url = `${topicsUrl(t.desk)}/${slugs.sort().map(encodeURIComponent).join()}`;
  if (!again && asked === t.slug + url) return;
  asked = t.slug + url;
  const n = ++reads;
  if (!slugs.length) {
    posts = { ...t, items: [] };
    return;
  }
  apiGet<TopicPostsResponse>(url).then(
    (r) => {
      if (n !== reads) return;
      posts = { ...t, items: conversationItems(r.items ?? []) };
      // (a tag the bridge reads and the chat doesn't: the topic picked)
      for (const it of posts.items)
        bridgePosts.set(it, (it.kind === 'assistant' && splitThread(it.text).topic) || t.slug);
      emit();
    },
    () => {
      if (n === reads) asked = '';
    },
  );
}

/** olderPosts' while the bridge has given none yet for the topic picked. */
export const UNREAD: TimelineItem[] = [];
let shownOlder = { posts, topics: null as DeskTopics | null, v: UNREAD };
/** The posts of Desk `desk`'s topic `slug` and its branches older than its chat on show has (its first item with a time), oldest
 *  first: those the bridge read as it was picked. The same array while neither they nor the chat's topics change. */
export function olderPosts(desk: string, slug: string): TimelineItem[] {
  const t = deskTopics();
  if (posts?.desk !== desk || posts.slug !== slug || t?.desk !== desk) return UNREAD;
  if (shownOlder.posts !== posts || shownOlder.topics !== t) {
    const from = t.items.find((it) => it.ts !== null)?.ts ?? Infinity;
    const slugs = topicFamily(slug, t.list);
    const v = posts.items.filter((it) => (it.ts ?? 0) < from && slugs.includes(bridgePosts.get(it)!));
    shownOlder = { posts, topics: t, v };
  }
  return shownOlder.v;
}

let picks = 0;
/** How many times a topic was picked or left (setTopic), so far: what moved on meanwhile tells it changed. */
export const topicPicks = (): number => picks;

/** Filters Desk `desk`'s chat to topic `slug` and its branches (null: shows all of it again), the posts the bridge has read. */
export function setTopic(desk: string, slug: string | null): void {
  picks++;
  store.topic = slug ? { desk, slug } : null;
  readPosts();
  emit();
}

/** Records a done pane as seen on this phone (see SeenDone). */
export function markPaneSeen(paneId: string): void {
  store.seenDone = markSeen(store.seenDone, store.appState ? paneWorkspaces(store.appState) : [], paneId);
  // best-effort: a storage failure must not stop the pane view from rendering
  try {
    localStorage.setItem(STORAGE_SEEN, JSON.stringify(store.seenDone));
  } catch {
    /* memory-only */
  }
}
