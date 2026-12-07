// @vitest-environment happy-dom
// A Desk's Recent activity (activity.ts, ui/Activity.tsx): a PC's right pane where no thread is open (ui/Thread.tsx's
// ThreadPane), folded to a strip, a thread in its place with its way back; a phone's tab in the drawer of Desks
// (ui/DeskPanel.tsx); its rows taking the chat to their posts (transcript.ts's activityPost), the line of the user's last
// look and the look itself (POST …/activity/seen), read again as the State's activity.last changes.
import { afterEach, beforeEach, describe, it, vi } from 'vitest';
import assert from 'node:assert/strict';
import { act } from 'react';
import { activityParts, FOLD_QUERY, newSince, SEEN_AFTER, setFolded } from '../src/activity.ts';
import { closeThread, setAppState, setThreadsCollapsed, setTopic, store } from '../src/store.ts';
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
  detail: null, due: null, count: 1, since: null, notice: null, toolUse: null, topic: null, ...rest });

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
// GET …/activity's answer (`before`: its ?before=, 0 for none)
let answer = (before: number): { events: ActivityEvent[]; more: boolean } => ({ events: before ? [] : events, more: false });
let reads = 0;
let seenPosts: unknown[] = [];
let log: ChatLog | null = null;
let chat: HTMLElement;
const unmounts: (() => Promise<void>)[] = [];

/** the recorded State, personal's activity mark as given; its p6 named w-docs, a second worker of its account */
function stateWith(mark: { last: number; seen: number; seenAt: number | null }): AppState {
  const s = structuredClone(recorded);
  s.orchestrators.find((o) => o.name === 'personal')!.activity = mark;
  s.workspaces.flatMap((w) => w.tabs).flatMap((t) => t.panes).find((p) => p.paneId === 'p6')!.agent!.herdrName = 'w-docs';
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
  answer = (before) => ({ events: before ? [] : events, more: false });
  reads = 0;
  seenPosts = [];
  setFolded(false);
  vi.spyOn(document, 'hasFocus').mockReturnValue(true);
  Element.prototype.scrollIntoView ??= () => {};
  vi.stubGlobal('fetch', (url: string, init?: RequestInit) => {
    const m = /\/api\/orchestrators\/personal\/activity(?:\?before=(\d+))?$/.exec(url);
    if (m) {
      reads++;
      const page = answer(Number(m[1] ?? 0));
      return Promise.resolve({ ok: true, status: 200, json: async () => page });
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
  setThreadsCollapsed(false);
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
    assert.ok(q && q.post.kind === 'tool_use' && q.lines[0] === 'toolu_ask', 'its card, by its call (two alike: the right one)');
    assert.deepEqual(activityPost(items, ev(9, 'worker_started', { agent: 'w-docs', toolUse: 'toolu_start' }))?.lines,
      ['> Replying to this notice: [yoicks] started w-docs (pane p9) in /src/b; delivered to w-docs: go']);
    assert.deepEqual(activityPost(items, EVENTS[2])?.lines, ['> Replying to your message: It waits for the event now.']);
    // a topic line's report, by its topic too: one naming no worker (a plan, a topic named as its worker) as well
    const topics = conversationItems([a('<!-- topic img-paste: mock, then API -->\nThe plan.', 6), a('<!-- topic w-solo: opened PR #2 -->\nIt is up.', 7),
      a('<!-- topic img-paste (w-api): opened PR #2 -->\nThe API.', 8)]);
    for (const [e, line] of [[ev(9, 'report', { text: 'mock, then API', topic: 'img-paste' }), 'The plan.'], [ev(9, 'report', { text: 'opened PR #2', topic: 'w-solo' }), 'It is up.'],
      [ev(9, 'report', { text: 'opened PR #2', topic: 'img-paste', agent: 'w-api' }), 'The API.']] as const) {
      assert.deepEqual(activityPost(topics, e)?.lines, [`> Replying to your message: ${line}`], line);
    }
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
    // folded and shown again: read again (a schedule's quiet runs are counted in place, `last` as it was)
    await fire(() => $(p, '[data-action="activity-fold"]')!.click());
    await fire(() => $(p, '[data-action="activity-unfold"]')!.click());
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    assert.equal(reads, 3);
  });

  it('keeps the older pages read while they follow on, never ones the bridge no longer has', async () => {
    // ids of their own: the log of an earlier test (the module's) has nothing that follows on to them
    const t = (id: number): ActivityEvent => ev(id, 'todo_added', { at: today, text: `t${id}` });
    answer = (before) => (before ? { events: [t(103), t(102), t(101)], more: false } : { events: [t(105), t(104)], more: true });
    await desk(CHAT, { last: 105, seen: 101, seenAt: today });
    const p = await pane();
    const ids = (): string[] => [...p.querySelectorAll<HTMLElement>('[data-activity]')].map((e) => e.dataset.activity!);
    assert.deepEqual(ids(), ['105', '104']);
    assert.equal($(p, '#activity-pane header [data-activity-new]')!.textContent, '2+ new', 'older ones not read yet may be new too');
    await fire(() => $(p, '[data-action="activity-older"]')!.click());
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    assert.deepEqual(ids(), ['105', '104', '103', '102', '101']);
    // one more, on a first page that follows on from them: kept
    answer = () => ({ events: [t(106), t(105), t(104)], more: true });
    await fire(() => setAppState(stateWith({ last: 106, seen: 101, seenAt: today })));
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    assert.deepEqual(ids(), ['106', '105', '104', '103', '102', '101']);
    // a first page that is all of it: what it doesn't have the bridge dropped
    answer = () => ({ events: [t(107), t(106), t(105), t(104)], more: false });
    await fire(() => setAppState(stateWith({ last: 107, seen: 101, seenAt: today })));
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    assert.deepEqual(ids(), ['107', '106', '105', '104']);
  });

  it('marks the question card of its own call, of two alike', async () => {
    const ask = (id: string, min: number): TimelineItem => ({ kind: 'tool_use', id, name: 'AskUserQuestion', summary: '', todos: null, sidechain: false, ts: today + min * 60_000,
      ask: [{ question: 'Merge now?', header: 'Merge', multiSelect: false, options: [{ label: 'Yes', description: '' }] }] });
    events = [ev(2, 'question_asked', { text: 'Merge now?', toolUse: 'toolu_b' }), ev(1, 'question_asked', { text: 'Merge now?', toolUse: 'toolu_a' })];
    await desk([u('Go', 1), ask('toolu_a', 2), u('Ask again', 3), ask('toolu_b', 4)]);
    const p = await pane();
    await fire(() => $(p, '[data-activity="1"]')!.click());
    await frame();
    const cards = chat.querySelectorAll<HTMLElement>('.chat-ask');
    assert.ok(cards.length === 2 && cards[0].hasAttribute('data-flash') && !cards[1].hasAttribute('data-flash'), 'the older one');
  });

  it('says when it couldn\'t read the log, with a way to try again', async () => {
    let fail = true;
    vi.stubGlobal('fetch', (url: string) => Promise.resolve(!/\/orchestrators\/work\/activity$/.test(url) ? { ok: true, status: 200, json: async () => ({ ok: true }) }
      : fail ? { ok: false, status: 500, json: async () => ({}) } : { ok: true, status: 200, json: async () => ({ events: EVENTS, more: false }) }));
    setAppState(stateWith({ last: 5, seen: 0, seenAt: null }));
    const r = await render(<ThreadPane desk="work" covered={false} />);
    unmounts.push(r.unmount);
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    assert.ok($(r.container, '[data-activity-failed]') && !r.container.textContent!.includes('Nothing has happened'), 'not an empty log');
    fail = false;
    await fire(() => $(r.container, '[data-activity-failed] button')!.click());
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    assert.ok($(r.container, '[data-activity="5"]') && !$(r.container, '[data-activity-failed]'));
  });

  it('keeps its days in order where a schedule\'s quiet runs moved on in place', async () => {
    events = [ev(3, 'todo_added', { text: 'x' }), ev(2, 'todo_added', { at: today - 86_400_000, text: 'y' }),
      ev(1, 'schedule_quiet', { at: today + 60_000, text: 'Reviews', count: 4, since: today - 2 * 86_400_000 })];
    await desk(CHAT);
    const p = await pane();
    assert.deepEqual(texts(p, '[data-activity-day]').map((t) => t.replace(/\s*·.*/, '')), ['Today', 'Yesterday'], 'no day twice');
  });

  it('opens the thread of the worker a row is about, from a wake-up about two', async () => {
    events = [ev(5, 'worker_status', { text: 'done', agent: 'w-docs', notice: '[yoicks] w-docs: working → done' })];
    const woke = u('[yoicks] w-review: working → done\n[yoicks] w-docs: working → done', 6);
    await desk([u(START, 1), u('[yoicks] started w-docs (pane p6) in /src/b; delivered to w-docs: go', 2), woke]);
    await fire(() => setThreadsCollapsed(true)); // a PC's chat keeping a line per worker event: the notices in their threads
    const p = await pane();
    assert.ok(!chat.textContent!.includes('w-docs: working → done'), 'in its thread alone');
    await fire(() => $(p, '[data-activity="5"]')!.click());
    assert.equal(store.thread?.key, 'w-docs');
    assert.ok($(p, '#thread-log [data-at]')?.textContent!.includes('w-docs: working → done'), 'at its notice');
  });

  it('has a row\'s topic as its chip, the event\'s own, else (an older bridge\'s event) its worker\'s; a tap filters the chat to it', async () => {
    events = [ev(8, 'report', { text: 'mock, then API', topic: 'img-paste' }), // a plan: no worker
      ev(7, 'report', { text: 'opened PR #2', agent: 'w-api', topic: 'img-paste' }), // its worker's latest topic is another
      // no topic (an older bridge's): their worker's latest, none without one
      ev(6, 'worker_status', { text: 'done', agent: 'w-api' }), ev(5, 'report', { text: 'opened PR #1, CI green', agent: 'w-review' }), ev(4, 'todo_added', { text: 'x' })];
    await desk([...CHAT, a('<!-- topic img-paste: mock, then API -->\nThe plan.', 5), a('<!-- topic img-paste (w-api): opened PR #2 -->\nThe API.', 6),
      a('<!-- topic docs (w-api): and the docs -->\nThe docs.', 7)]);
    const p = await pane();
    const chip = (id: number): string | undefined => $(p, `[data-activity="${id}"] [data-topic]`)?.dataset.topic;
    assert.deepEqual([8, 7, 6, 5, 4].map(chip), ['img-paste', 'img-paste', 'docs', 'w-review', undefined]);
    await fire(() => $(p, '[data-activity="8"] [data-topic]')!.click());
    assert.deepEqual(store.topic, { desk: 'personal', slug: 'img-paste' });
    await fire(() => setTopic('personal', null));
  });
});

describe('newSince', () => {
  it('counts what came since a look, a schedule\'s quiet runs not, and says where older ones may be new too', () => {
    assert.equal(newSince({ events: EVENTS, more: false }, 3), '2');
    assert.equal(newSince({ events: EVENTS, more: false }, 0), '', 'no look yet: no count');
    assert.equal(newSince({ events: [ev(9, 'schedule_quiet'), ev(8, 'todo_added')], more: true }, 7), '1');
    assert.equal(newSince({ events: [ev(9, 'todo_added'), ev(8, 'todo_added')], more: true }, 3), '2+');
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

  it('holds its tab still while a finger is down, as the rest of its column', async () => {
    await setWide(false);
    await desk(CHAT);
    const r = await render(<DeskDrawer desk="personal" dot={null} />);
    unmounts.push(r.unmount);
    await fire(() => openDeskDrawer('personal'));
    await act(async () => { await Promise.resolve(); });
    const column = $(r.container, '[data-desk-drawer] #desk-panel')!;
    const badge = (): string | null => $(column, '[data-desk-tabs] [data-activity-new]')?.textContent ?? null;
    assert.equal(badge(), '2');
    const touch = (type: string, fingers = 0): Promise<void> => fire(() => column.dispatchEvent(new TouchEvent(type, { bubbles: true,
      touches: Array.from({ length: fingers }, () => ({ clientX: 0 }) as Touch) })));
    await touch('touchstart', 1);
    const read = reads;
    events = [ev(6, 'worker_ended', { agent: 'w-review' }), ...EVENTS];
    await fire(() => setAppState(stateWith({ last: 6, seen: 3, seenAt: today })));
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    assert.ok(reads === read && badge() === '2', 'nothing read or drawn under the finger');
    await touch('touchend');
    await act(async () => { await new Promise((f) => setTimeout(f, 0)); await Promise.resolve(); await Promise.resolve(); });
    assert.ok(reads === read + 1 && badge() === '3', 'once it lifts');
  });
});
