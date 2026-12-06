// @vitest-environment happy-dom
// A Desk's Recent activity (activity.ts, ui/Activity.tsx): a PC's right pane where no thread is open (ui/Thread.tsx's
// ThreadPane), folded to a strip, a thread in its place with its way back; a phone's tab in the drawer of Desks
// (ui/DeskPanel.tsx); its rows taking the chat to their posts (transcript.ts's activityPost), the line of the user's last
// look and the look itself (POST …/activity/seen), read again as the State's activity.last changes.
import { afterEach, beforeEach, describe, it, vi } from 'vitest';
import assert from 'node:assert/strict';
import { act } from 'react';
import { activityParts, FOLD_QUERY, SEEN_AFTER, setFolded } from '../src/activity.ts';
import { closeThread, setAppState, store } from '../src/store.ts';
import { WIDE_QUERY } from '../src/theme.ts';
import { activityPost, conversationItems, type TimelineItem } from '../src/transcript.ts';
import type { ActivityEvent, AppState } from '../src/types.ts';
import { createChatLog, type ChatLog } from '../src/ui/ChatLog.tsx';
import { DeskDrawer, openDeskDrawer } from '../src/ui/DeskDrawer.tsx';
import { ThreadPane } from '../src/ui/Thread.tsx';
import { state as recorded } from './contract.gen.ts';
import { fakeMedia, fire, render } from './render.ts';

const today = new Date().setHours(9, 0, 0, 0);
const u = (text: string, min: number): TimelineItem => ({ kind: 'user', text, sidechain: false, ts: today + min * 60_000 });
const a = (text: string, min: number): TimelineItem => ({ kind: 'assistant', text, sidechain: false, ts: today + min * 60_000 });
const ev = (id: number, kind: ActivityEvent['kind'], rest: Partial<ActivityEvent> = {}): ActivityEvent => ({ id, at: today + id * 60_000, kind, text: '', agent: null, url: null,
  detail: null, due: null, count: 1, since: null, notice: null, toolUse: null, ...rest });

const START = '[yoicks] started w-review (pane p3) in /src/a; delivered to w-review: go';
const CHAT = [
  u('Review PR #1.', 1),
  u(START, 2),
  a('<!-- thread w-review: opened PR #1, CI green -->\nIt waits for the event now.', 3),
  u('[yoicks] w-review: working → done', 4),
];
// newest first, as the bridge answers
const EVENTS = [
  ev(5, 'todo_snoozed', { text: 'Delete the backup', due: today + 86_400_000 }), // nothing of it in the chat
  ev(4, 'worker_status', { text: 'done', agent: 'w-review', notice: '[yoicks] w-review: working → done' }),
  ev(3, 'report', { text: 'opened PR #1, CI green', agent: 'w-review', url: 'https://github.com/o/r/pull/1' }),
  ev(2, 'worker_started', { text: 'Review PR #1', agent: 'w-review' }),
  ev(1, 'deployed', { at: today - 86_400_000, text: 'Ab12Cd34', detail: 'v1.2.3' }), // yesterday
];

let events = EVENTS;
let reads = 0;
let seenPosts: unknown[] = [];
let log: ChatLog | null = null;
let chat: HTMLElement;
const unmounts: (() => Promise<void>)[] = [];

/** the recorded State, personal's activity mark as given */
function stateWith(mark: { last: number; seen: number; seenAt: number | null }): AppState {
  const s = structuredClone(recorded);
  s.orchestrators.find((o) => o.name === 'personal')!.activity = mark;
  return s;
}

/** Desk personal running on screen, its chat drawn from `items` in #screen. */
async function desk(items: TimelineItem[], mark = { last: 5, seen: 3, seenAt: today + 3 * 60_000 }): Promise<void> {
  setAppState(stateWith(mark));
  location.hash = '#/desk/personal';
  store.view.deskMode = true;
  store.view.activePaneId = 'hl:personal';
  const screen = document.body.appendChild(document.createElement('main'));
  screen.id = 'screen';
  chat = screen.appendChild(document.createElement('div'));
  chat.className = 'chat-log';
  unmounts.push(async () => { screen.remove(); });
  await act(async () => { log = createChatLog(chat, { desk: true, threads: 'personal', reply: () => {} }); log.reset(items); });
}
async function pane(): Promise<HTMLElement> {
  const r = await render(<ThreadPane desk="personal" covered={false} />);
  unmounts.push(r.unmount);
  await act(async () => { await Promise.resolve(); });
  return r.container;
}
const $ = (el: ParentNode, sel: string): HTMLElement | null => el.querySelector<HTMLElement>(sel);
const texts = (el: ParentNode, sel: string): string[] => [...el.querySelectorAll<HTMLElement>(sel)].map((e) => e.textContent!.trim());
const frame = (): Promise<void> => act(() => new Promise<void>((f) => requestAnimationFrame(() => f())));

let setWide: (on: boolean) => Promise<void>;
let setRoomy: (on: boolean) => Promise<void>;
beforeEach(() => {
  setWide = fakeMedia(WIDE_QUERY, true);
  setRoomy = fakeMedia(FOLD_QUERY, true);
  events = EVENTS;
  reads = 0;
  seenPosts = [];
  setFolded(false);
  vi.spyOn(document, 'hasFocus').mockReturnValue(true);
  Element.prototype.scrollIntoView ??= () => {};
  vi.stubGlobal('fetch', (url: string, init?: RequestInit) => {
    if (/\/api\/orchestrators\/personal\/activity$/.test(url)) {
      reads++;
      return Promise.resolve({ ok: true, status: 200, json: async () => ({ events, more: false }) });
    }
    if (url.endsWith('/activity/seen')) seenPosts.push(JSON.parse(String(init?.body)));
    return Promise.resolve({ ok: true, status: 200, json: async () => ({ ok: true }) });
  });
});
afterEach(async () => {
  for (const un of unmounts.splice(0)) await un();
  await act(async () => { log?.destroy(); await Promise.resolve(); });
  log = null;
  closeThread();
  setAppState(null);
  store.view.deskMode = false;
  store.view.activePaneId = null;
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('where an event is in the Desk\'s chat (activityPost)', () => {
  const todoCall: TimelineItem = { kind: 'tool_use', id: 'toolu_todo', name: 'mcp__yoicks__todo', summary: '', todos: null, ask: null, sidechain: false, ts: today };
  const ask: TimelineItem = { kind: 'tool_use', id: 'toolu_ask', name: 'AskUserQuestion', summary: '', todos: null,
    ask: [{ question: 'Which PR first?', header: 'Order', multiSelect: false, options: [{ label: '#1', description: '' }] }], sidechain: false, ts: today };
  const start: TimelineItem = { kind: 'tool_use', id: 'toolu_start', name: 'mcp__yoicks__agent_start', summary: 'w-docs', todos: null, ask: null, sidechain: false, ts: today };
  const started: TimelineItem = { kind: 'tool_result', forId: 'toolu_start', text: 'started w-docs (pane p9) in /src/b; delivered to w-docs: go', isError: false, truncated: false, sidechain: false, ts: today };
  const items = conversationItems([...CHAT, todoCall, a('I added it to your list.', 5), ask, start, started]);

  it('finds its notice, its todo call\'s post, its question, its start\'s line and the post it reports', () => {
    assert.deepEqual(activityPost(items, EVENTS[1])?.lines, ['> Replying to this notice: [yoicks] w-review: working → done']);
    assert.deepEqual(activityPost(items, ev(9, 'todo_added', { toolUse: 'toolu_todo' }))?.lines, ['> Replying to your message: I added it to your list.']);
    const q = activityPost(items, ev(9, 'question_asked', { toolUse: 'toolu_ask' }));
    assert.ok(q && q.post.kind === 'tool_use' && q.lines[0] === '> Replying to your message: Which PR first?', 'its card');
    assert.deepEqual(activityPost(items, ev(9, 'worker_started', { agent: 'w-docs', toolUse: 'toolu_start' }))?.lines,
      ['> Replying to this notice: [yoicks] started w-docs (pane p9) in /src/b; delivered to w-docs: go']);
    assert.deepEqual(activityPost(items, EVENTS[2])?.lines, ['> Replying to your message: It waits for the event now.']);
  });

  it('has none where the chat has nothing of it', () => {
    for (const e of [EVENTS[0], EVENTS[4], ev(9, 'report', { text: 'something else', agent: 'w-review' }), ev(9, 'worker_status', { notice: '[yoicks] w-x: working → done' })]) {
      assert.equal(activityPost(items, e), null, e.kind);
    }
  });

  it('says what each did', () => {
    const words = (e: ActivityEvent): string => activityParts(e).map((p) => p.text).join('');
    assert.equal(words(EVENTS[1]), 'w-review finished');
    assert.equal(words(EVENTS[2]), 'w-review opened PR #1, CI green');
    assert.equal(words(ev(9, 'report', { text: 'both touch render.ts', agent: 'a', detail: 'a, b' })), 'a, b both touch render.ts');
    assert.equal(words(ev(9, 'schedule_quiet', { text: 'Reviews', count: 3, since: new Date(today).setHours(8, 5) })), 'Reviews ran 3× since 08:05: nothing new');
    assert.equal(words(ev(9, 'question_answered', { text: 'Which PR first?', detail: '#1' })), 'You answered the Desk: Which PR first? → #1');
    assert.deepEqual(activityParts(EVENTS[3]).filter((p) => p.worker).map((p) => p.text), ['w-review'], 'its worker: a name to open');
  });
});

describe('a PC\'s right pane', () => {
  it('shows the Desk\'s Recent activity where no thread is open: by day, newest first, the line where the user last looked', async () => {
    await desk(CHAT);
    const p = await pane();
    assert.ok($(p, '#activity-pane') && !$(p, '#thread-pane'));
    assert.equal(reads, 1, 'read as it shows');
    assert.deepEqual(texts(p, '[data-activity-day]').map((t) => t.replace(/\s*·.*/, '')), ['Today', 'Yesterday']);
    assert.deepEqual([...p.querySelectorAll<HTMLElement>('[data-activity], [data-activity-seen]')].map((e) => e.dataset.activity ?? 'seen'), ['5', '4', 'seen', '3', '2', '1']);
    assert.equal($(p, '#activity-pane header [data-activity-new]')!.textContent, '2 new', 'what came since the last look');
    assert.equal($(p, '[data-activity="3"] [data-activity-link]')!.getAttribute('href'), 'https://github.com/o/r/pull/1');
    assert.equal($(p, '[data-activity="3"] [data-activity-link]')!.textContent, 'r#1 ↗');
    assert.equal($(p, '[data-activity="5"]')!.getAttribute('role'), 'listitem', 'nothing of it in the chat: no button');
    assert.equal($(p, '[data-activity="4"]')!.getAttribute('tabindex'), '0', 'its notice in the chat: a button');
    assert.equal($(p, '#activity-pane > [role="separator"]')?.getAttribute('aria-controls'), 'activity-pane', 'the thread\'s handle (ui/Resize.tsx)');
  });

  it('takes the chat to a row\'s post and marks it; a PR\'s link is the PR\'s alone', async () => {
    await desk(CHAT);
    const p = await pane();
    await fire(() => $(p, '[data-activity="3"]')!.click());
    await frame();
    const marked = chat.querySelector<HTMLElement>('[data-flash]');
    assert.ok(marked?.textContent!.includes('It waits for the event now.'), 'its post, marked');
    assert.ok($(p, '[data-activity="3"][data-picked]'), 'the row it came from');
    delete marked!.dataset.flash;
    document.addEventListener('click', (e) => e.preventDefault(), { capture: true, once: true }); // (no tab opened here)
    await fire(() => $(p, '[data-activity="3"] [data-activity-link]')!.click());
    await frame();
    assert.ok(!chat.querySelector('[data-flash]'), 'the link: no jump');
  });

  it('opens a worker\'s thread from its name, in the pane\'s place; ← Activity and Escape go back', async () => {
    await desk(CHAT);
    const p = await pane();
    await fire(() => $(p, '[data-activity="4"] [data-agent="w-review"]')!.click());
    assert.equal(store.thread?.key, 'w-review');
    assert.ok($(p, '#thread-pane') && !$(p, '#activity-pane'), 'the thread in its place');
    assert.equal($(p, '#btn-thread-close')!.getAttribute('aria-label'), 'Back to Recent activity, 2 new');
    await fire(() => $(p, '#btn-thread-close')!.click());
    assert.ok(store.thread === null && $(p, '#activity-pane'));
    await fire(() => $(p, '[data-activity="4"] [data-agent="w-review"]')!.click());
    await fire(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    assert.ok(store.thread === null && $(p, '#activity-pane'), 'Escape');
  });

  it('folds to a strip and opens again, the choice kept; a narrow window starts folded; a thread opens it', async () => {
    await desk(CHAT);
    const p = await pane();
    await fire(() => $(p, '[data-action="activity-fold"]')!.click());
    assert.ok($(p, '#activity-pane[data-folded]') && localStorage.getItem('herdr_activity_folded') === '1');
    assert.equal($(p, '[data-action="activity-unfold"]')!.getAttribute('aria-label'), 'Show Recent activity, 2 new');
    await fire(() => $(p, '[data-action="activity-unfold"]')!.click());
    assert.ok($(p, '#activity-pane:not([data-folded])') && localStorage.getItem('herdr_activity_folded') === '0');
    // no choice made: by the window
    await fire(() => setFolded(null));
    assert.ok($(p, '#activity-pane:not([data-folded])'), 'room for it');
    await setRoomy(false);
    assert.ok($(p, '#activity-pane[data-folded]'), 'too narrow: folded');
    await fire(() => $(chat, '.chat-thread [data-agent="w-review"]')!.click());
    assert.ok($(p, '#thread-pane') && localStorage.getItem('herdr_activity_folded') === '0', 'a thread opened while folded: the pane open');
    await fire(() => $(p, '[data-action="activity-fold"]')!.click());
    assert.ok(store.thread === null && $(p, '#activity-pane[data-folded]'), 'folded from a thread: closed with it');
  });

  it('marks what the user looked at, once in view for a while with the window focused; the line stays while they look', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await desk(CHAT);
    const p = await pane();
    await act(async () => { await vi.advanceTimersByTimeAsync(SEEN_AFTER - 100); });
    assert.deepEqual(seenPosts, [], 'not yet');
    await act(async () => { await vi.advanceTimersByTimeAsync(200); });
    assert.deepEqual(seenPosts, [{ id: 5 }]);
    // the bridge's mark moves (its State): the line stays where it was while they look
    await fire(() => setAppState(stateWith({ last: 5, seen: 5, seenAt: today + 6 * 60_000 })));
    assert.ok($(p, '[data-activity-seen]'), 'still there');
    // they leave and come back: it moves
    (document.hasFocus as unknown as { mockReturnValue(v: boolean): void }).mockReturnValue(false);
    await fire(() => window.dispatchEvent(new Event('blur')));
    (document.hasFocus as unknown as { mockReturnValue(v: boolean): void }).mockReturnValue(true);
    await fire(() => window.dispatchEvent(new Event('focus')));
    assert.ok(!$(p, '[data-activity-seen]') && !$(p, '#activity-pane header [data-activity-new]'), 'nothing new since');
  });

  it('marks nothing while the window isn\'t focused', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    (document.hasFocus as unknown as { mockReturnValue(v: boolean): void }).mockReturnValue(false);
    await desk(CHAT);
    await pane();
    await act(async () => { await vi.advanceTimersByTimeAsync(SEEN_AFTER * 3); });
    assert.deepEqual(seenPosts, []);
  });

  it('reads the log again when the State says it changed, not for any other State', async () => {
    await desk(CHAT);
    const p = await pane();
    assert.equal(reads, 1);
    await fire(() => setAppState(stateWith({ last: 5, seen: 3, seenAt: today })));
    await act(async () => { await Promise.resolve(); });
    assert.equal(reads, 1, 'same last: no read');
    events = [ev(6, 'worker_ended', { agent: 'w-review' }), ...EVENTS];
    await fire(() => setAppState(stateWith({ last: 6, seen: 3, seenAt: today })));
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    assert.equal(reads, 2);
    assert.ok($(p, '[data-activity="6"]')?.textContent!.includes('w-review ended'));
  });
});

describe('a phone\'s drawer of Desks', () => {
  it('has Desk | Activity: the list, and a row that closes the drawer onto its post in the chat', async () => {
    await setWide(false);
    await desk(CHAT);
    const r = await render(<DeskDrawer desk="personal" dot={null} />);
    unmounts.push(r.unmount);
    await fire(() => openDeskDrawer('personal'));
    await act(async () => { await Promise.resolve(); });
    const drawer = (): HTMLElement | null => $(r.container, '[data-desk-drawer]');
    assert.ok($(drawer()!, '[data-panel="needs"]') && !$(drawer()!, '[data-activity]'), 'Desk first');
    assert.equal($(drawer()!, '[data-desk-tabs] [data-activity-new]')!.textContent, '2');
    await fire(() => [...drawer()!.querySelectorAll<HTMLInputElement>('[data-desk-tabs] input')].find((i) => i.value === 'activity')!.click());
    assert.ok(!$(drawer()!, '[data-panel="needs"]') && $(drawer()!, '[data-activity="3"]'), 'its list in place of the Desk\'s');
    const closed = new Promise<void>((done) => addEventListener('popstate', () => done(), { once: true }));
    await fire(() => $(drawer()!, '[data-activity="3"]')!.click());
    await act(() => closed);
    await frame();
    assert.ok(!drawer() && history.state?.deskDrawer === undefined, 'the drawer closed');
    assert.ok(chat.querySelector('[data-flash]')?.textContent!.includes('It waits for the event now.'), 'its post, marked');
  });
});
