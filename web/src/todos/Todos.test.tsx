// @vitest-environment happy-dom
import { useState, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, it, vi } from 'vitest';
import assert from 'node:assert/strict';
import { clearToasts, getToasts } from '../shared/notify.ts';
import { setAppState, setDeskChat, setTopic, store } from '../shared/store.ts';
import { WIDE_QUERY } from '../theme.ts';
import { actionLabel, dayAt, dueLabel, linkLabel, localInput, nextMorning, snoozeChoices, splitTodos, todoDue, todoRequest, UNDO_WINDOW, whenLabel } from './todos.ts';
import { LONG_PRESS } from '../shared/swipe.ts';
import { conversationItems, quoteLine, type TimelineItem } from '../transcript.ts';
import type { AppState, OrchestratorView, TodoItem } from '../types.ts';
import { needsYou, Todos, useMinute } from './Todos.tsx';
import { state as recorded } from '../../test/contract.gen.ts';
import { fakeMedia, fire, render } from '../../test/render.ts';

const at = (d: string): number => new Date(d).getTime(); // local time, as the labels are
const NOW = at('2026-11-27T12:00:00');
const item = (id: string, text: string, rest: Partial<TodoItem> = {}): TodoItem =>
  ({ id, text, agent: null, url: null, due: null, createdAt: NOW - 60_000, note: null, source: null, ...rest });

describe('todos.ts', () => {
  it('splits the items to do now (oldest first) from the ones due later (soonest first)', () => {
    const items = [item('a', 'a'), item('b', 'b', { due: at('2026-11-28T09:00:00') }), item('c', 'c', { due: NOW }),
      item('d', 'd', { due: at('2026-11-27T18:00:00') })];
    const { now, later } = splitTodos(items, NOW);
    assert.deepEqual(now.map((i) => i.id), ['a', 'c'], 'come due at its time');
    assert.deepEqual(later.map((i) => i.id), ['d', 'b']);
  });

  it('shows a link only for http(s): a GitHub PR by its repository and number, any other by its host', () => {
    assert.equal(linkLabel('https://github.com/o/herdr-yoicks/pull/119'), 'herdr-yoicks#119');
    assert.equal(linkLabel('https://github.com/o/r.js/pull/7/files?w=1#diff'), 'r.js#7', 'a page of the PR');
    for (const other of ['https://github.com/o/r', 'https://github.com/o/r/issues/7', 'https://github.com/o/r/pull/x', 'https://github.com/o/r/pull/0', 'https://example.com/o/r/pull/7'])
      assert.equal(linkLabel(other), new URL(other).host, other);
    assert.equal(linkLabel('http://127.0.0.1:8390/x'), '127.0.0.1:8390');
    for (const bad of ['javascript:alert(1)', 'data:text/html,x', 'ftp://h/x', '/relative', 'not a url']) assert.equal(linkLabel(bad), null, bad);
  });

  it("snooze's presets: in 1 and 3 hours (to the minute), this evening while an hour or more ahead, tomorrow morning", () => {
    const show = (now: number): string[] => snoozeChoices(now).map((c) => `${c.label} ${localInput(c.at)}`);
    assert.deepEqual(show(at('2026-11-27T12:00:20')), ['In 1 hour 2026-11-27T13:01', 'In 3 hours 2026-11-27T15:01',
      'This evening 2026-11-27T18:00', 'Tomorrow morning 2026-11-28T09:00']);
    const labels = (now: number): string[] => snoozeChoices(now).map((c) => c.label);
    assert.deepEqual(labels(at('2026-11-27T17:00:00')), ['In 1 hour', 'In 3 hours', 'This evening', 'Tomorrow morning'], 'an hour ahead: still');
    assert.deepEqual(labels(at('2026-11-27T17:01:00')), ['In 1 hour', 'In 3 hours', 'Tomorrow morning']);
    assert.deepEqual(show(at('2026-11-30T23:30:00')), ['In 1 hour 2026-12-01T00:30', 'In 3 hours 2026-12-01T02:30', 'Tomorrow morning 2026-12-01T09:00']);
  });

  it("late at night (before 05:00) tomorrow morning is the coming one, that same day's, ahead of its evening", () => {
    const show = (now: number): string[] => snoozeChoices(now).map((c) => `${c.label} ${localInput(c.at)}`);
    // 01:30 on the 29th, still up: "tomorrow 09:00" is in 7.5 hours, not in 31.5
    assert.deepEqual(show(at('2026-11-29T01:30:00')), ['In 1 hour 2026-11-29T02:30', 'In 3 hours 2026-11-29T04:30',
      'Tomorrow morning 2026-11-29T09:00', 'This evening 2026-11-29T18:00']);
    const morning = (now: string): string => localInput(nextMorning(at(now)));
    assert.equal(morning('2026-11-28T23:59:00'), '2026-11-29T09:00');
    assert.equal(morning('2026-11-29T00:00:00'), '2026-11-29T09:00');
    assert.equal(morning('2026-11-29T04:59:59'), '2026-11-29T09:00');
    assert.equal(morning('2026-11-29T05:00:00'), '2026-11-30T09:00', "up early: the next day's");
    assert.equal(morning('2026-11-29T08:00:00'), '2026-11-30T09:00');
  });

  it('writes a day and time out in full', () => {
    assert.equal(whenLabel(at('2026-11-29T09:00:00')), 'Sun 11/29 09:00');
    assert.equal(whenLabel(at('2026-12-01T00:05:00')), 'Tue 12/1 00:05');
  });

  it('reads a day and a time of day typed 24-hour; NaN for anything else', () => {
    for (const t of ['18:30', '18.30', '1830', ' 18:30 ', '１８：３０', '１８３０']) assert.equal(localInput(dayAt('2026-11-29', t)), '2026-11-29T18:30', t);
    for (const [t, want] of [['9:05', '09:05'], ['905', '09:05'], ['09:05', '09:05'], ['9', '09:00'], ['0', '00:00'], ['23:59', '23:59']])
      assert.equal(localInput(dayAt('2026-11-29', t)), `2026-11-29T${want}`, t);
    for (const t of ['24:00', '18:60', '183', '6pm', '18:3', '', '1:2:3']) assert.ok(Number.isNaN(dayAt('2026-11-29', t)), t);
    for (const d of ['', '11/29/2026', '2026-11-29T09:00']) assert.ok(Number.isNaN(dayAt(d, '09:00')), d);
  });

  it('names the day of a due', () => {
    assert.deepEqual(dueLabel(at('2026-11-27T18:30:00'), NOW), { text: 'today 18:30', past: false });
    assert.deepEqual(dueLabel(at('2026-11-28T09:00:00'), NOW), { text: 'tomorrow 09:00', past: false });
    assert.deepEqual(dueLabel(at('2026-11-26T09:05:00'), NOW), { text: 'yesterday 09:05', past: true });
    assert.deepEqual(dueLabel(at('2026-12-03T09:00:00'), NOW), { text: '12/3 09:00', past: false });
    assert.deepEqual(dueLabel(NOW, NOW), { text: 'today 12:00', past: true });
  });

  it("writes an item's due out at night while it is ahead: today and tomorrow read either way then", () => {
    const night = at('2026-11-29T01:30:00');
    assert.deepEqual(todoDue(at('2026-11-30T09:00:00'), night), { text: 'Mon 11/30 09:00', past: false });
    assert.deepEqual(todoDue(at('2026-11-29T09:00:00'), night), { text: 'Sun 11/29 09:00', past: false });
    assert.deepEqual(todoDue(at('2026-11-29T00:30:00'), night), { text: 'today 00:30', past: true });
    assert.deepEqual(todoDue(at('2026-11-28T18:00:00'), night), { text: 'yesterday 18:00', past: true });
    assert.deepEqual(todoDue(at('2026-11-30T09:00:00'), at('2026-11-29T05:00:00')), { text: 'tomorrow 09:00', past: false });
    assert.deepEqual(todoDue(at('2026-11-27T18:30:00'), NOW), { text: 'today 18:30', past: false });
  });

  it('an item acted on: what its row says for the undo window (5 s), and the request that goes after it', () => {
    assert.equal(UNDO_WINDOW, 5_000);
    const snooze = { kind: 'snooze', due: at('2026-11-29T09:00:00') } as const;
    assert.deepEqual([{ kind: 'done' } as const, { kind: 'dismiss' } as const, snooze].map(actionLabel), ['Done', 'Dismissed', 'Snoozed until Sun 11/29 09:00']);
    assert.deepEqual(todoRequest('personal', 'a1b2c3', { kind: 'done' }), { method: 'DELETE', path: '/api/orchestrators/personal/todos/a1b2c3' });
    assert.deepEqual(todoRequest('personal', 'a1b2c3', { kind: 'dismiss' }), { method: 'DELETE', path: '/api/orchestrators/personal/todos/a1b2c3?dismiss=1' });
    assert.deepEqual(todoRequest('my desk', 'a/b', snooze), { method: 'PATCH', path: '/api/orchestrators/my%20desk/todos/a%2Fb', body: { due: snooze.due } });
  });
});

describe('Todos', () => {
  let reqs: { method: string; url: string; body?: string; answer: (status: number, body: unknown) => void }[];
  let unmount: () => Promise<void>;
  let container: HTMLElement;
  const desk = (todos: TodoItem[]): OrchestratorView => ({ ...structuredClone(recorded.orchestrators[0]), todos });
  // drawn from the State, as the app's: a sent request ends as the State shows it
  const show = async (o: OrchestratorView, now = NOW): Promise<void> => {
    const s = structuredClone(recorded);
    s.orchestrators[0] = o;
    setAppState(s);
    ({ container, unmount } = await render(<Todos o={o} now={now} />));
  };
  const row = (id: string): HTMLElement => container.querySelector<HTMLElement>(`[data-todo="${id}"]`)!;
  const menu = (): HTMLElement | null => container.querySelector<HTMLElement>('[role="menu"]');
  // its items, each divider between them a "—"
  const items = (): string[] => [...menu()!.querySelectorAll<HTMLElement>('[role="menuitem"], .mantine-Menu-divider')]
    .map((b) => b.getAttribute('role') === 'menuitem' ? b.querySelector('.mantine-Menu-itemLabel')!.textContent! : '—');
  // an item as it shows: `<id>:<its text>` (not its buttons'), or once acted on `<id>~<its line>` (not Undo)
  const rows = (): string[] => [...container.querySelectorAll<HTMLElement>('.desk-todo')].map((r) => {
    const c = r.cloneNode(true) as HTMLElement;
    for (const b of c.querySelectorAll(r.dataset.todoUndo != null ? '[data-action], [aria-hidden]' : '[data-action]')) b.remove(); // a line's mark too
    return r.dataset.todoUndo != null ? `${r.dataset.todoUndo}~${c.textContent}` : `${r.dataset.todo}:${c.textContent}`;
  });
  const check = (id: string): HTMLElement => row(id).querySelector<HTMLElement>('[data-action="todo-check"]')!;
  const undoOf = (id: string): HTMLElement | null => container.querySelector<HTMLElement>(`[data-todo-undo="${id}"] [data-action="todo-undo"]`);
  const pass = (ms: number): Promise<void> => fire(() => { vi.advanceTimersByTime(ms); });

  beforeEach(() => {
    reqs = [];
    unmount = async () => {};
    vi.stubGlobal('fetch', (url: string, init: RequestInit = {}) => new Promise((res) => {
      reqs.push({ method: init.method ?? 'GET', url, body: init.body as string | undefined, answer: (status, body) => res({ ok: status < 400, status, json: async () => body }) });
    }));
    clearToasts();
    setAppState(structuredClone(recorded));
  });
  afterEach(async () => { await unmount(); vi.unstubAllGlobals(); vi.useRealTimers(); });

  it('draws nothing without items', async () => {
    await show(desk([]));
    assert.equal(container.querySelector('.desk-todos'), null);
  });

  it('lists what to do now with its worker, its link (a PR by its repository and number) and its due; the rest under Later', async () => {
    await show(desk([
      item('a1b2c3', 'merge PR #119', { agent: 'w-todo', url: 'https://github.com/o/herdr-yoicks/pull/119' }),
      item('d4e5f6', 'delete ~/backup.tgz', { due: at('2026-11-28T09:00:00') }),
      item('0a0b0c', 'run /login in side', { due: at('2026-11-27T09:00:00') }),
    ]));
    assert.deepEqual(rows(), ['a1b2c3:merge PR #119w-todoherdr-yoicks#119 ↗', '0a0b0c:run /login in sidedue today 09:00']);
    const link = container.querySelector<HTMLAnchorElement>('[data-link="herdr-yoicks#119"]')!;
    assert.equal(link.getAttribute('href'), 'https://github.com/o/herdr-yoicks/pull/119');
    assert.equal(link.getAttribute('target'), '_blank');
    assert.equal(link.getAttribute('rel'), 'noopener noreferrer');
    assert.equal(container.querySelector<HTMLElement>('[data-todo="0a0b0c"] [data-due]')!.dataset.due, 'past');
    // later: closed until tapped
    const later = container.querySelector<HTMLElement>('[data-action="todo-later"]')!;
    assert.equal(later.textContent, 'Later (1) ›');
    await fire(() => later.click());
    assert.equal(later.getAttribute('aria-expanded'), 'true');
    assert.deepEqual(rows().slice(2), ['d4e5f6:delete ~/backup.tgztomorrow 09:00']);
  });

  it('a note: a dim line under its text, cut at two lines (all of it on hover); an item without one has none', async () => {
    await show(desk([item('a1b2c3', 'merge it', { note: 'the release waits on it' }), item('d4e5f6', 'log in')]));
    const note = row('a1b2c3').querySelector<HTMLElement>('[data-todo-note]')!;
    assert.deepEqual([note.textContent, note.title, note.dataset.lineClamp], ['the release waits on it', 'the release waits on it', 'true']);
    assert.ok(note.previousElementSibling?.textContent === 'merge it', 'under its text');
    assert.equal(row('d4e5f6').querySelector('[data-todo-note]'), null);
  });

  it("Show in chat, where the Desk's chat on show has the post it came from: after `close`, that post scrolled to and marked; none for an item from before or one the chat doesn't have", async () => {
    const o = desk([item('a1b2c3', 'merge it', { source: 'toolu_1' }), item('d4e5f6', 'log in'), item('0a0b0c', 'older', { source: 'toolu_9' })]);
    const call: TimelineItem = { kind: 'tool_use', id: 'toolu_1', name: 'mcp__yoicks__todo', summary: '', todos: null, ask: null, sidechain: false, ts: null };
    const owner = {};
    setDeskChat(owner, { desk: o.name, items: conversationItems([{ kind: 'user', text: 'what is left?', sidechain: false, ts: null }, call,
      { kind: 'assistant', text: '<!-- thread w-review: PR #1 -->\nPR #1 is ready to merge.', sidechain: false, ts: null }], new Map()) }); // w-review: p3's herdr name
    const screen = document.body.appendChild(document.createElement('div'));
    screen.id = 'screen';
    const post = screen.appendChild(document.createElement('div')).appendChild(document.createElement('div'));
    post.parentElement!.className = 'chat-log';
    post.dataset.quote = quoteLine('you', 'PR #1 is ready to merge.');
    const scrolled = vi.fn();
    Element.prototype.scrollIntoView = scrolled;
    location.hash = '#/desk/personal';
    try {
      const closed: (boolean | undefined)[] = [];
      setAppState({ ...structuredClone(recorded), orchestrators: [o] });
      ({ container, unmount } = await render(<Todos o={o} now={NOW} close={(f) => closed.push(f)} />));
      await fire(() => row('a1b2c3').click());
      assert.deepEqual(items(), ['Mark done', 'DismissNot needed: no follow-up', '—', 'Snooze…Remind me later', '—', 'Show in chatThe post it came from']);
      await fire(() => menu()!.querySelector<HTMLElement>('[data-action="todo-show"]')!.click());
      assert.deepEqual(closed, [false], "the drawer of Desks it is in closed first, the focus left where it is");
      await fire(() => new Promise((r) => requestAnimationFrame(r)));
      assert.ok(scrolled.mock.instances[0] === post && post.dataset.flash === '', 'on the next frame: scrolled to and marked');
      for (const id of ['d4e5f6', '0a0b0c']) {
        await fire(() => row(id).click());
        const m = container.querySelector(`[data-todo-menu="${id}"]`);
        assert.ok(m && !m.querySelector('[data-action="todo-show"]'), id);
        await fire(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })));
      }
      // its post gone from the chat on show (a reload's shorter tail): it says so, the drawer left open
      post.remove();
      await fire(() => row('a1b2c3').click());
      await fire(() => menu()!.querySelector<HTMLElement>('[data-action="todo-show"]')!.click());
      assert.deepEqual([closed.length, getToasts().at(-1)?.title], [1, 'Not in this chat']);
    } finally {
      setDeskChat(owner, null);
      screen.remove();
    }
  });

  it("filters the Desk's chat on show to its worker's topic from the worker's name, after `close` (a phone's drawer of Desks)", async () => {
    const o = desk([item('a1b2c3', 'merge it', { agent: 'w-review' })]);
    const owner = {};
    setDeskChat(owner, { desk: o.name, items: conversationItems([{ kind: 'assistant', text: '<!-- topic img (w-review): PR #1 -->\nPR #1 is open.', sidechain: false, ts: null }], new Map()) });
    Object.assign(store.view, { deskMode: true, activePaneId: `hl:${o.name}` });
    location.hash = `#/desk/${o.name}`;
    try {
      const closed: (boolean | undefined)[] = [];
      setAppState({ ...structuredClone(recorded), orchestrators: [o] });
      ({ container, unmount } = await render(<Todos o={o} now={NOW} close={(f) => closed.push(f)} />));
      await fire(() => row('a1b2c3').querySelector<HTMLElement>('[data-agent="w-review"]')!.click());
      assert.deepEqual(closed, [false], 'the drawer closed first, the focus left where it is');
      assert.deepEqual(store.topic, { desk: o.name, slug: 'img' });
      assert.ok(container.querySelector('[role="menu"]') === null, 'its own click, not the row\'s menu');
    } finally {
      setDeskChat(owner, null);
      setTopic(o.name, null);
      Object.assign(store.view, { deskMode: false, activePaneId: null });
    }
  });

  it("doesn't link a url that isn't http(s)", async () => {
    await show(desk([item('a1b2c3', 'x', { url: 'javascript:alert(1)' })]));
    assert.equal(container.querySelector('.desk-todo a'), null);
  });

  it("opens the worker's drawer by its herdr name (a phone's: a PC's opens it in herdr), not the item's menu", async () => {
    fakeMedia(WIDE_QUERY, false);
    await show(desk([item('a1b2c3', 'merge it', { agent: 'w-review' })])); // p3's name in the recording
    location.hash = '#/desk/personal';
    await fire(() => container.querySelector<HTMLElement>('[data-agent="w-review"]')!.click());
    assert.equal(location.hash, '#/pane/p3');
    assert.equal(menu(), null);
  });

  it('a tap on an item opens its menu: Mark done and Dismiss, Snooze…, Ask the orchestrator where the Desk has a composer (off while its question is open), a divider between each', async () => {
    const o = desk([item('a1b2c3', 'merge it')]);
    await show(o);
    assert.equal(menu(), null);
    await fire(() => row('a1b2c3').click());
    assert.deepEqual(items(), ['Mark done', 'DismissNot needed: no follow-up', '—', 'Snooze…Remind me later']);
    await unmount();
    let asked = 0;
    ({ container, unmount } = await render(<Todos o={o} now={NOW} ask={() => { asked++; }} />));
    await fire(() => row('a1b2c3').click());
    assert.deepEqual(items(), ['Mark done', 'DismissNot needed: no follow-up', '—', 'Snooze…Remind me later', '—', 'Ask the orchestrator']);
    await fire(() => menu()!.querySelector<HTMLElement>('[data-action="todo-ask"]')!.click());
    assert.equal(asked, 1);
    assert.equal(menu(), null, 'closed by it');
    await unmount();
    o.headless = { ...structuredClone(recorded.orchestrators[0]).headless!, pending: { id: 'q', questions: [] } } as OrchestratorView['headless'];
    ({ container, unmount } = await render(<Todos o={o} now={NOW} ask={() => { asked++; }} />));
    await fire(() => row('a1b2c3').click());
    const ask = menu()!.querySelector<HTMLButtonElement>('[data-action="todo-ask"]')!;
    assert.deepEqual([ask.disabled, items()[5]], [true, 'Ask the orchestratorAnswer its question first']);
  });

  it('the keyboard: Enter or Space on an item opens its menu, the arrows move in it, Escape closes it and puts the focus back', async () => {
    await show(desk([item('a1b2c3', 'merge it')]));
    const r = row('a1b2c3');
    assert.equal(r.tabIndex, 0);
    for (const key of ['Enter', ' ']) {
      r.focus();
      await fire(() => r.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })));
      assert.ok(menu(), key);
      await fire(() => menu()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })));
      assert.ok(document.activeElement === menu()!.querySelector('[data-action="todo-done"]'), `${key}: on Mark done`);
      // Mantine's Escape is the dropdown's own: sent from inside
      await fire(() => document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
      assert.equal(menu(), null, `${key}: Escape`);
      await fire(() => new Promise<void>((res) => { setTimeout(res, 30); })); // Mantine puts the focus back after 10 ms
      assert.ok(document.activeElement === r, `${key}: back on the item`);
    }
  });

  it('○ ticks it off once the undo window is over: meanwhile its row says Done with Undo and nothing is sent; a gone one is no error, a failure brings it back and says so', async () => {
    vi.useFakeTimers();
    await show(desk([item('a1b2c3', 'merge it'), item('d4e5f6', 'log in')]));
    await fire(() => check('a1b2c3').click());
    assert.deepEqual(rows(), ['a1b2c3~Done: merge it', 'd4e5f6:log in']);
    assert.equal(menu(), null, 'not its menu');
    assert.ok(document.activeElement === undoOf('a1b2c3'), 'the focus, gone with ○, on Undo');
    await pass(UNDO_WINDOW - 1);
    assert.deepEqual(reqs, [], 'nothing before the window is over');
    await pass(1);
    assert.deepEqual(reqs.map((r) => `${r.method} ${r.url}`), ['DELETE /api/orchestrators/personal/todos/a1b2c3']);
    assert.deepEqual(rows(), ['a1b2c3~Done: merge it', 'd4e5f6:log in'], 'until the State push drops it, with no Undo now');
    await fire(() => reqs[0].answer(404, { error: { code: 'not_found', message: 'no item' } }));
    assert.equal(getToasts().length, 0);
    await fire(() => check('d4e5f6').click());
    await pass(UNDO_WINDOW);
    await fire(() => reqs[1].answer(500, { error: { code: 'error', message: 'could not save the to-do list: disk full' } }));
    assert.deepEqual(getToasts().map((t) => `${t.title}: ${t.body}`), ['Could not tick it off: could not save the to-do list: disk full']);
    assert.deepEqual(rows(), ['a1b2c3~Done: merge it', 'd4e5f6:log in'], 'back, to tick off again');
  });

  it('Undo sends nothing, ever: the item is back as it was, the focus on it', async () => {
    vi.useFakeTimers();
    await show(desk([item('a1b2c3', 'merge it')]));
    await fire(() => check('a1b2c3').click());
    await pass(UNDO_WINDOW - 1);
    await fire(() => undoOf('a1b2c3')!.click());
    assert.deepEqual(rows(), ['a1b2c3:merge it']);
    assert.ok(document.activeElement === row('a1b2c3'), 'the focus, gone with Undo, on the item');
    await pass(60_000);
    assert.deepEqual(reqs, []);
  });

  it("✓ Done (a mouse's, on hover) ticks it off as ○ (a touch screen's) does; ⋯ opens its menu, whose Mark done is the same", async () => {
    vi.useFakeTimers();
    await show(desk([item('a1b2c3', 'merge it'), item('d4e5f6', 'log in'), item('0a0b0c', 'rotate it')]));
    await fire(() => row('a1b2c3').querySelector<HTMLElement>('[data-action="todo-row-done"]')!.click());
    assert.equal(menu(), null, 'not its menu');
    await fire(() => row('d4e5f6').querySelector<HTMLElement>('[data-action="todo-more"]')!.click());
    assert.ok(container.querySelector('[data-todo-menu="d4e5f6"]') && menu(), 'its menu');
    await fire(() => menu()!.querySelector<HTMLElement>('[data-action="todo-done"]')!.click());
    assert.equal(menu(), null, 'closed by it');
    assert.deepEqual(rows(), ['a1b2c3~Done: merge it', 'd4e5f6~Done: log in', '0a0b0c:rotate it'], 'two at once');
    await pass(UNDO_WINDOW);
    assert.deepEqual(reqs.map((r) => `${r.method} ${r.url}`), ['DELETE /api/orchestrators/personal/todos/a1b2c3', 'DELETE /api/orchestrators/personal/todos/d4e5f6']);
  });

  it('two at once each have their own window and Undo; a State push meanwhile keeps their rows', async () => {
    vi.useFakeTimers();
    const o = desk([item('a1b2c3', 'merge it'), item('d4e5f6', 'log in')]);
    let push: (o: OrchestratorView) => void = () => {};
    const Live = (): ReactNode => { const [now, set] = useState(o); push = set; return <Todos o={now} now={NOW} />; };
    ({ container, unmount } = await render(<Live />));
    await fire(() => check('a1b2c3').click());
    await pass(2_000);
    await fire(() => check('d4e5f6').click());
    // a push: the list as the bridge has it now, one more item on it
    await fire(() => push({ ...structuredClone(o), todos: [...structuredClone(o.todos!), item('0a0b0c', 'rotate it')] }));
    assert.deepEqual(rows(), ['a1b2c3~Done: merge it', 'd4e5f6~Done: log in', '0a0b0c:rotate it']);
    await fire(() => undoOf('d4e5f6')!.click());
    await pass(UNDO_WINDOW - 2_000);
    assert.deepEqual(reqs.map((r) => r.url), ['/api/orchestrators/personal/todos/a1b2c3'], "the first's window over, the second undone");
    await pass(60_000);
    assert.equal(reqs.length, 1);
  });

  it('a done goes once its window is over though its list is gone (a drawer closed, another Desk on show)', async () => {
    vi.useFakeTimers();
    await show(desk([item('a1b2c3', 'merge it')]));
    await fire(() => check('a1b2c3').click());
    await unmount();
    await pass(UNDO_WINDOW);
    assert.deepEqual(reqs.map((r) => `${r.method} ${r.url}`), ['DELETE /api/orchestrators/personal/todos/a1b2c3']);
    await show(desk([item('a1b2c3', 'merge it')])); // shown again before the State push drops it: on its way
    assert.deepEqual(rows(), ['a1b2c3~Done: merge it']);
    await fire(() => reqs[0].answer(200, { ok: true }));
  });

  it('✕ dismisses it after the window: the same DELETE with ?dismiss=1, never read as done; a failure says so', async () => {
    vi.useFakeTimers();
    await show(desk([item('a1b2c3', 'merge it'), item('d4e5f6', 'log in')]));
    const dismiss = async (id: string): Promise<void> => {
      await fire(() => row(id).click());
      await fire(() => menu()!.querySelector<HTMLElement>('[data-action="todo-dismiss"]')!.click());
    };
    await dismiss('a1b2c3');
    assert.deepEqual(rows(), ['a1b2c3~Dismissed: merge it', 'd4e5f6:log in']);
    await pass(UNDO_WINDOW);
    assert.deepEqual(reqs.map((r) => `${r.method} ${r.url}`), ['DELETE /api/orchestrators/personal/todos/a1b2c3?dismiss=1']);
    await fire(() => reqs[0].answer(200, { ok: true }));
    await dismiss('d4e5f6');
    await pass(UNDO_WINDOW);
    await fire(() => reqs[1].answer(500, { error: { code: 'error', message: 'could not save the to-do list: disk full' } }));
    assert.deepEqual(getToasts().map((t) => `${t.title}: ${t.body}`), ['Could not dismiss it: could not save the to-do list: disk full']);
    assert.deepEqual(rows().slice(1), ['d4e5f6:log in'], 'back');
  });

  describe('a finger on an item (a touch screen)', () => {
    // happy-dom lays nothing out: an item 300px wide, the actions a swipe left uncovers 216px
    beforeEach(() => {
      vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) {
        return this.dataset.todoActs != null ? 216 : 300;
      });
    });
    afterEach(() => { vi.restoreAllMocks(); });
    const wrap = (id: string): HTMLElement => row(id).parentElement!;
    const sheet = (): HTMLElement | null => container.querySelector<HTMLElement>('[data-todo-sheet]');
    const acts = (id: string): HTMLElement => container.querySelector<HTMLElement>(`[data-todo-acts="${id}"]`)!;
    // a finger on `el` at time 0: each point `[x, y, ms]` a move, the last one where it lifts; returns that touchend
    const finger = async (el: Element, ...pts: [number, number, number][]): Promise<TouchEvent> => {
      const send = (type: string, [x, y, t]: [number, number, number]): TouchEvent => {
        const touch = new Touch({ identifier: 1, target: el, clientX: x, clientY: y });
        const e = new TouchEvent(type, { bubbles: true, cancelable: true, touches: type === 'touchend' ? [] : [touch], changedTouches: [touch] });
        Object.defineProperty(e, 'timeStamp', { value: t });
        el.dispatchEvent(e);
        return e;
      };
      await fire(() => { send('touchstart', [100, 20, 0]); });
      for (const p of pts.slice(0, -1)) await fire(() => { send('touchmove', p); });
      let end!: TouchEvent;
      await fire(() => { end = send('touchend', pts.at(-1)!); });
      return end;
    };
    // a finger held still on `el` past LONG_PRESS, its timer run, then lifted
    const press = async (el: Element): Promise<TouchEvent> => {
      const send = (type: string, t: number): TouchEvent => {
        const touch = new Touch({ identifier: 1, target: el, clientX: 100, clientY: 20 });
        const e = new TouchEvent(type, { bubbles: true, cancelable: true, touches: type === 'touchend' ? [] : [touch], changedTouches: [touch] });
        Object.defineProperty(e, 'timeStamp', { value: t });
        el.dispatchEvent(e);
        return e;
      };
      await fire(() => { send('touchstart', 0); });
      await pass(LONG_PRESS);
      let end!: TouchEvent;
      await fire(() => { end = send('touchend', LONG_PRESS + 100); });
      return end;
    };

    it("its sheet has its note in full, under its text, and Show in chat where its menu has it", async () => {
      vi.useFakeTimers();
      const note = 'the release waits on it, and the phone screens are the last thing to look at before the merge';
      const o = desk([item('a1b2c3', 'merge it', { note, source: 'toolu_1' })]);
      const owner = {};
      setDeskChat(owner, { desk: o.name, items: conversationItems([{ kind: 'tool_use', id: 'toolu_1', name: 'mcp__yoicks__todo', summary: '', todos: null, ask: null, sidechain: false, ts: null },
        { kind: 'assistant', text: 'PR #1 is ready to merge.', sidechain: false, ts: null }], new Map()) });
      try {
        ({ container, unmount } = await render(<Todos o={o} now={NOW} />));
        await press(row('a1b2c3'));
        assert.equal(sheet()!.querySelector('[data-sheet-note]')!.textContent, note);
        assert.deepEqual([...sheet()!.querySelectorAll<HTMLElement>('[data-action]')].map((b) => b.dataset.action),
          ['todo-done', 'todo-dismiss', 'todo-snooze', 'todo-show', 'sheet-cancel']);
      } finally {
        setDeskChat(owner, null);
      }
    });

    it('a swipe right past DONE_AT of its width ticks it off, sent after the undo window; short of it, it goes back', async () => {
      vi.useFakeTimers();
      await show(desk([item('a1b2c3', 'merge it'), item('d4e5f6', 'log in')]));
      const short = await finger(row('d4e5f6'), [130, 22, 20], [160, 22, 40], [200, 22, 60]); // 100px: past it at 105
      assert.ok(short.defaultPrevented, 'a swipe: no click after it');
      assert.equal(row('d4e5f6').style.transform, '', 'back');
      const t = row('a1b2c3');
      const end = await finger(t, [120, 21, 20], [160, 22, 40], [220, 24, 60]); // 120px
      assert.ok(end.defaultPrevented);
      assert.deepEqual(rows(), ['a1b2c3~Done: merge it', 'd4e5f6:log in']);
      assert.ok(!menu(), 'not its menu');
      await pass(UNDO_WINDOW - 1);
      assert.deepEqual(reqs, [], 'nothing before the window is over');
      await pass(1);
      assert.deepEqual(reqs.map((r) => `${r.method} ${r.url}`), ['DELETE /api/orchestrators/personal/todos/a1b2c3']);
    });

    it('the face follows the finger across, its done marked once past DONE_AT; a vertical drag is the scroll, and does nothing', async () => {
      vi.useFakeTimers();
      await show(desk([item('a1b2c3', 'merge it')]));
      const t = row('a1b2c3');
      // each event sent: whether it was cancelled
      const sent: boolean[] = [];
      const send = (type: string, x: number, y: number): void => {
        const touch = new Touch({ identifier: 1, target: t, clientX: x, clientY: y });
        const e = new TouchEvent(type, { bubbles: true, cancelable: true, touches: [touch], changedTouches: [touch] });
        t.dispatchEvent(e);
        sent.push(e.defaultPrevented);
      };
      await fire(() => { send('touchstart', 100, 20); send('touchmove', 104, 20); send('touchmove', 150, 20); });
      assert.deepEqual(sent, [false, false, true], "a swipe's moves are its own (no scroll, no fling: Chrome would take the next tap to stop it), not before it is one");
      assert.deepEqual([t.style.transform, wrap('a1b2c3').dataset.swipe, wrap('a1b2c3').hasAttribute('data-armed')], ['translateX(50px)', 'right', false]);
      await fire(() => { send('touchmove', 210, 20); });
      assert.deepEqual([t.style.transform, wrap('a1b2c3').hasAttribute('data-armed')], ['translateX(110px)', true]);
      await fire(() => { send('touchmove', 100, 20); });
      assert.equal(wrap('a1b2c3').hasAttribute('data-armed'), false, 'back under it');
      await fire(() => { t.dispatchEvent(new TouchEvent('touchcancel', { bubbles: true })); });
      assert.equal(t.style.transform, '', 'a cancel puts it back');
      sent.length = 0;
      await fire(() => { send('touchstart', 100, 20); send('touchmove', 102, 40); send('touchmove', 160, 50); t.dispatchEvent(new TouchEvent('touchend', { bubbles: true, cancelable: true })); });
      assert.deepEqual(sent, [false, false, false], "a scroll's are the list's");
      // down, then across: a scroll it stays, held past a long press too
      const end = await finger(t, [102, 40, 20], [180, 60, 40], [240, 60, LONG_PRESS + 200]);
      await pass(LONG_PRESS);
      assert.equal(end.defaultPrevented, false, "the list's");
      assert.deepEqual([t.style.transform, !!sheet(), !!menu(), rows()], ['', false, false, ['a1b2c3:merge it']]);
    });

    it('a swipe left uncovers Snooze, Dismiss and More: each does as its menu does; a tap on it or anywhere else puts them away', async () => {
      vi.useFakeTimers();
      await show(desk([item('a1b2c3', 'merge it'), item('d4e5f6', 'log in')]));
      const t = row('a1b2c3');
      const open = async (): Promise<void> => { await finger(row('a1b2c3'), [80, 20, 20], [20, 21, 40], [-200, 22, 60]); };
      await open();
      assert.deepEqual([t.style.transform, wrap('a1b2c3').dataset.swipe], ['translateX(-216px)', 'left'], 'as far as its actions, no further');
      assert.deepEqual([...acts('a1b2c3').querySelectorAll('button')].map((b) => `${b.dataset.action}:${b.textContent}`),
        ['swipe-snooze:Snooze', 'swipe-dismiss:Dismiss', 'swipe-more:More']);
      // a tap on the item: they go, and its menu doesn't open
      const tap = await finger(t, [100, 20, 50]);
      assert.ok(tap.defaultPrevented, 'no click');
      assert.equal(t.style.transform, '');
      // a tap elsewhere
      await open();
      await fire(() => { row('d4e5f6').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); });
      assert.equal(t.style.transform, '', 'away');
      // Snooze: its choices right under the item, where the finger was; ✕ puts them away
      await open();
      await fire(() => acts('a1b2c3').querySelector<HTMLElement>('[data-action="swipe-snooze"]')!.click());
      const panel = container.querySelector<HTMLElement>('[data-snooze-panel="a1b2c3"]');
      assert.ok(panel !== null && wrap('a1b2c3').nextElementSibling === panel, 'its panel, next to the item');
      assert.deepEqual([...panel!.querySelectorAll<HTMLElement>('[data-snooze-at], [data-action="snooze-own"]')].map((b) => b.textContent),
        ['In 1 hourFri 11/27 13:00', 'In 3 hoursFri 11/27 15:00', 'This eveningFri 11/27 18:00', 'Tomorrow morningSat 11/28 09:00', 'Pick a date & time…›']);
      assert.equal(t.style.transform, '', 'they went');
      await fire(() => panel!.querySelector<HTMLElement>('[data-action="snooze-cancel"]')!.click());
      assert.ok(container.querySelector('[data-snooze-panel]') === null, 'cancelled');
      // More: its sheet
      await open();
      await fire(() => acts('a1b2c3').querySelector<HTMLElement>('[data-action="swipe-more"]')!.click());
      assert.ok(sheet(), 'its sheet');
      await fire(() => sheet()!.querySelector<HTMLElement>('[data-action="sheet-cancel"]')!.click());
      // Dismiss: after the window
      await open();
      await fire(() => acts('a1b2c3').querySelector<HTMLElement>('[data-action="swipe-dismiss"]')!.click());
      assert.deepEqual(rows(), ['a1b2c3~Dismissed: merge it', 'd4e5f6:log in']);
      await pass(UNDO_WINDOW);
      assert.deepEqual(reqs.map((r) => `${r.method} ${r.url}`), ['DELETE /api/orchestrators/personal/todos/a1b2c3?dismiss=1']);
      // it fails: the item is back, as it was before the swipe (no actions out, no offset)
      await fire(() => reqs[0].answer(500, { error: { code: 'error', message: 'disk full' } }));
      assert.deepEqual(rows(), ['a1b2c3:merge it', 'd4e5f6:log in']);
      const still = await finger(row('a1b2c3'), [100, 20, 50]);
      assert.equal(still.defaultPrevented, false, 'a tap is its click (its menu), not one putting actions away');
      const touch = new Touch({ identifier: 1, target: row('a1b2c3'), clientX: 100, clientY: 20 });
      const moveTo = new Touch({ identifier: 1, target: row('a1b2c3'), clientX: 140, clientY: 20 });
      await fire(() => {
        row('a1b2c3').dispatchEvent(new TouchEvent('touchstart', { bubbles: true, cancelable: true, touches: [touch], changedTouches: [touch] }));
        row('a1b2c3').dispatchEvent(new TouchEvent('touchmove', { bubbles: true, cancelable: true, touches: [moveTo], changedTouches: [moveTo] }));
      });
      assert.equal(row('a1b2c3').style.transform, 'translateX(40px)', 'a swipe from where it rests');
      await fire(() => { row('a1b2c3').dispatchEvent(new TouchEvent('touchcancel', { bubbles: true })); });
    });

    it("a long press opens its sheet over the list, its menu's actions, the pressed item as it was: no click after the lift, and the first tap in it is taken", async () => {
      vi.useFakeTimers();
      vi.setSystemTime(NOW);
      let asked = 0;
      ({ container, unmount } = await render(<Todos o={desk([item('a1b2c3', 'merge it'), item('d4e5f6', 'log in')])} now={NOW} ask={() => { asked++; }} />));
      const t = row('a1b2c3');
      const end = await press(t);
      assert.ok(row('a1b2c3') === t && t.isConnected, 'the pressed item, not drawn anew');
      assert.ok(end.defaultPrevented, "its lift's click cancelled: the sheet under the finger would take it");
      assert.ok(!menu(), 'not its menu');
      const s = sheet()!;
      assert.equal(s.dataset.todoSheet, 'a1b2c3');
      assert.deepEqual([...s.querySelectorAll<HTMLElement>('[data-action]')].map((b) => b.dataset.action),
        ['todo-done', 'todo-dismiss', 'todo-snooze', 'todo-ask', 'sheet-cancel'], "its menu's, then Cancel");
      // its first tap: Mark done
      await fire(() => s.querySelector<HTMLElement>('[data-action="todo-done"]')!.click());
      assert.ok(!sheet(), 'closed');
      assert.deepEqual(rows(), ['a1b2c3~Done: merge it', 'd4e5f6:log in']);
      assert.ok(document.activeElement === undoOf('a1b2c3'), 'the focus on Undo');
      // Ask closes it too
      await press(row('d4e5f6'));
      await fire(() => sheet()!.querySelector<HTMLElement>('[data-action="todo-ask"]')!.click());
      assert.deepEqual([asked, !!sheet()], [1, false]);
      // Snooze… opens its choices right under it, in the sheet, which stays; a preset closes it, its line with Undo in its place
      await press(row('d4e5f6'));
      const sn = sheet()!.querySelector<HTMLElement>('[data-action="todo-snooze"]')!;
      await fire(() => sn.click());
      const choices = sheet()!.querySelector<HTMLElement>('[data-snooze="d4e5f6"]');
      assert.ok(choices !== null && sn.nextElementSibling?.firstElementChild === choices, 'right under Snooze…, in the sheet');
      assert.deepEqual([sn.getAttribute('aria-expanded'), sn.textContent], ['true', 'Snooze…Remind me later▾']);
      assert.deepEqual([...sheet()!.querySelectorAll<HTMLElement>('[data-action]')].map((b) => b.dataset.action),
        ['todo-done', 'todo-dismiss', 'todo-snooze', 'snooze-own', 'todo-ask', 'sheet-cancel'], 'the presets (no data-action) and Pick a date & time… under it');
      await fire(() => [...choices!.querySelectorAll<HTMLElement>('[data-snooze-at]')].at(-1)!.click()); // tomorrow morning
      assert.ok(!sheet(), 'closed');
      assert.deepEqual(rows(), ['a1b2c3~Done: merge it', 'd4e5f6~Snoozed until Sat 11/28 09:00: log in']);
      await fire(() => undoOf('d4e5f6')!.click());
      // a move before LONG_PRESS: no press
      await finger(row('d4e5f6'), [100, 40, 100], [100, 40, LONG_PRESS + 100]);
      await pass(LONG_PRESS);
      assert.ok(!sheet(), 'a scroll, no sheet');
      await fire(() => undoOf('a1b2c3')!.click()); // nothing left on its way for the next test
    });
  });

  it('Snooze… opens its choices right under it, the menu staying open: a preset or a day and time of its own (24-hour) puts it off (PATCH {due}) after the window; one not ahead or unreadable, or a failure, says so', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(at('2026-11-27T12:00:00'));
    await show(desk([item('a1b2c3', 'merge it'), item('d4e5f6', 'log in')]));
    const choices = (): HTMLElement | null => container.querySelector<HTMLElement>('[data-snooze="a1b2c3"]');
    const snoozeItem = (): HTMLElement => menu()!.querySelector<HTMLElement>('[data-action="todo-snooze"]')!;
    const open = async (): Promise<void> => {
      await fire(() => row('a1b2c3').click());
      await fire(() => snoozeItem().click());
    };
    await open();
    assert.ok(menu() !== null, 'the menu stays open');
    assert.ok(snoozeItem().nextElementSibling === choices(), 'right under Snooze…, in the menu');
    assert.equal(snoozeItem().getAttribute('aria-expanded'), 'true');
    assert.deepEqual(items(), ['Mark done', 'DismissNot needed: no follow-up', '—', 'Snooze…Remind me later',
      'In 1 hour', 'In 3 hours', 'This evening', 'Tomorrow morning', 'Pick a date & time…'], 'its menu items, so the arrows go through them');
    const presets = [...choices()!.querySelectorAll<HTMLButtonElement>('[data-snooze-at]')];
    assert.deepEqual(presets.map((b) => b.textContent), ['In 1 hourFri 11/27 13:00', 'In 3 hoursFri 11/27 15:00', 'This eveningFri 11/27 18:00', 'Tomorrow morningSat 11/28 09:00']);
    // Snooze… again: they go, the menu still open
    await fire(() => snoozeItem().click());
    assert.ok(choices() === null && menu() !== null, 'folded');
    assert.equal(snoozeItem().getAttribute('aria-expanded'), 'false');
    await fire(() => snoozeItem().click());
    await fire(() => choices()!.querySelectorAll<HTMLButtonElement>('[data-snooze-at]')[1].click());
    assert.ok(choices() === null && menu() === null, 'closed');
    assert.deepEqual(rows(), ['a1b2c3~Snoozed until Fri 11/27 15:00: merge it', 'd4e5f6:log in']);
    assert.ok(document.activeElement === undoOf('a1b2c3'), 'the focus, gone with the menu, on Undo');
    await pass(UNDO_WINDOW);
    assert.deepEqual(reqs.map((r) => `${r.method} ${r.url} ${r.body}`), [`PATCH /api/orchestrators/personal/todos/a1b2c3 {"due":${at('2026-11-27T15:00:00')}}`]);
    await fire(() => reqs[0].answer(200, { ok: true }));
    assert.deepEqual(rows(), ['a1b2c3~Snoozed until Fri 11/27 15:00: merge it', 'd4e5f6:log in'], 'answered: its line until the State has its new due');
    const pushed = structuredClone(recorded);
    pushed.orchestrators[0].todos = [item('a1b2c3', 'merge it', { due: at('2026-11-27T15:00:00') }), item('d4e5f6', 'log in')];
    await unmount(); // drawn nowhere, the State ends it
    await fire(() => setAppState(pushed));
    await show(desk([item('a1b2c3', 'merge it'), item('d4e5f6', 'log in')])); // drawn again as before, for what follows
    assert.deepEqual(rows(), ['a1b2c3:merge it', 'd4e5f6:log in'], 'over: itself again');
    assert.equal(getToasts().length, 0, 'its row said it');
    // its own day and time, under Pick a date & time… (tomorrow morning's to start with); one not ahead, or not a day
    // and a time, is refused here
    await open();
    assert.equal(choices()!.querySelector('[data-snooze-form]'), null, 'not until asked');
    await fire(() => choices()!.querySelector<HTMLElement>('[data-action="snooze-own"]')!.click());
    assert.ok(menu() !== null, 'the menu stays open');
    const day = choices()!.querySelector<HTMLInputElement>('[data-snooze-day]')!;
    const time = choices()!.querySelector<HTMLInputElement>('[data-snooze-time]')!;
    assert.deepEqual([day.type, day.value, day.min, time.value], ['date', '2026-11-28', '2026-11-27', '09:00']);
    const go = choices()!.querySelector<HTMLElement>('[data-action="snooze-at"]')!;
    for (const [d, t, said] of [['2026-11-27', '11:00', 'Pick a time ahead.'], ['2026-11-27', '25:00', 'Pick a day, and a time as 18:30.'], ['', '20:30', 'Pick a day, and a time as 18:30.']]) {
      day.value = d;
      time.value = t;
      await fire(() => go.click());
      assert.equal(choices()!.querySelector('[data-snooze-error]')?.textContent, said, `${d} ${t}`);
    }
    day.value = '2026-11-29';
    time.value = '2030';
    await fire(() => go.click());
    await pass(UNDO_WINDOW);
    assert.equal(reqs.length, 2);
    assert.equal(reqs[1].body, `{"due":${at('2026-11-29T20:30:00')}}`);
    await fire(() => reqs[1].answer(500, { error: { code: 'error', message: 'could not save the to-do list: disk full' } }));
    assert.deepEqual(getToasts().map((t) => `${t.title}: ${t.body}`), ['Could not snooze it: could not save the to-do list: disk full']);
    assert.deepEqual(rows(), ['a1b2c3:merge it', 'd4e5f6:log in'], 'back');
  });

  it("a request's failure puts back only its own action: one taken since (its own due's snooze over at once) still goes", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    const due = snoozeChoices(NOW)[0].at;
    await show(desk([item('a1b2c3', 'merge it', { due })]));
    await fire(() => container.querySelector<HTMLElement>('[data-action="todo-later"]')!.click());
    await fire(() => row('a1b2c3').click());
    await fire(() => menu()!.querySelector<HTMLElement>('[data-action="todo-snooze"]')!.click());
    await fire(() => menu()!.querySelector<HTMLElement>(`[data-snooze-at="${due}"]`)!.click());
    await pass(UNDO_WINDOW);
    assert.ok(container.querySelector('[data-todo-undo]') === null, 'snoozed to the due it has: itself at once');
    await fire(() => check('a1b2c3').click());
    await fire(() => reqs[0].answer(500, { error: { code: 'error', message: 'disk full' } }));
    assert.deepEqual(getToasts().map((t) => t.title), ['Could not snooze it']);
    assert.ok(undoOf('a1b2c3') !== null, 'the done, still in its window');
    await pass(UNDO_WINDOW);
    assert.deepEqual(reqs.map((r) => `${r.method} ${r.url}`), [`PATCH /api/orchestrators/personal/todos/a1b2c3`, 'DELETE /api/orchestrators/personal/todos/a1b2c3']);
    await fire(() => reqs[1].answer(500, { error: { code: 'error', message: 'disk full' } })); // nothing left on its way
  });

  it("a preset refused (the clock moved on past it with no tick: a phone just woken) says so under the choices, the menu staying open", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(at('2026-11-28T10:00:00')); // drawn at NOW, the day before: its tomorrow morning is past
    await show(desk([item('a1b2c3', 'merge it')]));
    await fire(() => row('a1b2c3').click());
    await fire(() => menu()!.querySelector<HTMLElement>('[data-action="todo-snooze"]')!.click());
    await fire(() => [...menu()!.querySelectorAll<HTMLElement>('[data-snooze-at]')].at(-1)!.click()); // tomorrow morning, 11/28 09:00
    assert.ok(menu() !== null, 'still open');
    assert.equal(menu()!.querySelector('[data-snooze-error]')?.textContent, 'Pick a time ahead.');
    assert.deepEqual(rows(), ['a1b2c3:merge it']);
    await pass(UNDO_WINDOW);
    assert.deepEqual(reqs, []);
  });

  it('the keyboard: Snooze… (Enter) opens its choices under it, the arrows go on into them, a field keeps its own; Escape closes the menu and puts the focus back on the item', async () => {
    await show(desk([item('a1b2c3', 'merge it')]));
    const r = row('a1b2c3');
    const key = (k: string, on = document.activeElement!): Promise<void> => fire(() => { on.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })); });
    r.focus();
    await key('Enter');
    await key('ArrowDown', menu()!); // Mark done
    await key('ArrowDown');
    await key('ArrowDown');
    const snoozeItem = menu()!.querySelector<HTMLElement>('[data-action="todo-snooze"]')!;
    assert.ok(document.activeElement === snoozeItem, 'on Snooze…');
    await fire(() => snoozeItem.click()); // its Enter: a button's click
    await key('ArrowDown');
    assert.ok(document.activeElement === menu()!.querySelector('[data-snooze-at]'), 'on In 1 hour, right under it');
    for (let i = 0; i < 4; i++) await key('ArrowDown');
    const own = menu()!.querySelector<HTMLElement>('[data-action="snooze-own"]')!;
    assert.ok(document.activeElement === own, 'on Pick a date & time…');
    await fire(() => own.click());
    const day = menu()!.querySelector<HTMLInputElement>('[data-snooze-day]')!;
    day.focus();
    await key('ArrowDown');
    assert.ok(document.activeElement === day, "the arrows in a field are the field's (its day's parts)");
    await key('Escape');
    assert.ok(menu() === null, 'Escape');
    await fire(() => new Promise<void>((res) => { setTimeout(res, 30); })); // Mantine puts the focus back after 10 ms
    assert.ok(document.activeElement === r, 'back on the item');
  });

  it("at 01:30 Snooze… names each preset's day: tomorrow morning is that same day's 09:00, and it is what is sent", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(at('2026-11-29T01:30:00'));
    await show(desk([item('a1b2c3', 'merge it')]), Date.now());
    await fire(() => row('a1b2c3').click());
    await fire(() => menu()!.querySelector<HTMLElement>('[data-action="todo-snooze"]')!.click());
    const panel = container.querySelector<HTMLElement>('[data-snooze="a1b2c3"]')!;
    const presets = [...panel.querySelectorAll<HTMLButtonElement>('[data-snooze-at]')];
    assert.deepEqual(presets.map((b) => b.textContent), ['In 1 hourSun 11/29 02:30', 'In 3 hoursSun 11/29 04:30', 'Tomorrow morningSun 11/29 09:00', 'This eveningSun 11/29 18:00']);
    await fire(() => panel.querySelector<HTMLElement>('[data-action="snooze-own"]')!.click());
    assert.equal(panel.querySelector<HTMLInputElement>('[data-snooze-day]')!.value, '2026-11-29', 'its own day: that same morning');
    await fire(() => presets[2].click());
    assert.deepEqual(rows(), ['a1b2c3~Snoozed until Sun 11/29 09:00: merge it']);
    await pass(UNDO_WINDOW);
    assert.equal(reqs[0].body, `{"due":${at('2026-11-29T09:00:00')}}`);
    await fire(() => reqs[0].answer(200, { ok: true }));
  });

  it("Snooze…'s presets follow the clock while its panel stays open; a pick is the time shown, and In 1 hour an hour from the tap where that clock is behind", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(at('2026-11-29T01:30:10'));
    const o = desk([item('a1b2c3', 'merge it')]);
    const Live = (): ReactNode => <Todos o={o} now={useMinute()} />;
    ({ container, unmount } = await render(<Live />));
    const open = async (): Promise<void> => {
      await fire(() => row('a1b2c3').click());
      await fire(() => menu()!.querySelector<HTMLElement>('[data-action="todo-snooze"]')!.click());
    };
    const presets = (): HTMLButtonElement[] => [...container.querySelectorAll<HTMLButtonElement>('[data-snooze-at]')];
    const shown = (): string[] => presets().map((b) => b.textContent!);
    // what a pick puts it off to, as its row says; then undone, and its panel opened again
    const picked = async (i: number): Promise<string> => {
      await fire(() => presets()[i].click());
      const said = rows()[0];
      await fire(() => undoOf('a1b2c3')!.click());
      await open();
      return said;
    };
    await open();
    assert.deepEqual(shown(), ['In 1 hourSun 11/29 02:31', 'In 3 hoursSun 11/29 04:31', 'Tomorrow morningSun 11/29 09:00', 'This eveningSun 11/29 18:00']);
    vi.setSystemTime(at('2026-11-29T01:31:00') + 5); // the minute just turned, its tick not run yet: the clock is not behind
    assert.equal(await picked(1), 'a1b2c3~Snoozed until Sun 11/29 04:31: merge it', 'the time it shows');
    await fire(() => { vi.advanceTimersByTime(30 * 60_000); }); // left open half an hour: each says what it comes to now
    assert.deepEqual(shown(), ['In 1 hourSun 11/29 03:01', 'In 3 hoursSun 11/29 05:01', 'Tomorrow morningSun 11/29 09:00', 'This eveningSun 11/29 18:00']);
    assert.equal(await picked(1), 'a1b2c3~Snoozed until Sun 11/29 05:01: merge it', 'the time it shows'); // 02:01:00.005, drawn at the minute's start
    vi.setSystemTime(at('2026-11-29T02:02:00') + 5); // a minute on, the tick a moment late: not behind either
    assert.equal(await picked(1), 'a1b2c3~Snoozed until Sun 11/29 05:01: merge it', 'the time it shows');
    vi.setSystemTime(at('2026-11-29T07:00:10')); // the clock moved on with no tick (a phone just woken)
    assert.equal(await picked(2), 'a1b2c3~Snoozed until Sun 11/29 09:00: merge it', "a named one: the time it shows, not the next day's");
    assert.equal(await picked(0), 'a1b2c3~Snoozed until Sun 11/29 08:01: merge it', 'an hour from the tap, not from when it was drawn');
    assert.deepEqual(reqs, [], 'each undone');
  });

  it('an item put off waits under Later, by its date at night, and is back as due by itself at its minute, with no State push', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(at('2026-11-29T01:31:10'));
    const o = desk([item('a1b2c3', 'merge it', { due: at('2026-11-29T09:00:00') })]);
    const Live = (): ReactNode => <Todos o={o} now={useMinute()} />;
    ({ container, unmount } = await render(<Live />));
    const until = (t: string): Promise<void> => fire(() => { vi.advanceTimersByTime(at(t) - Date.now()); });
    assert.deepEqual(rows(), []);
    await fire(() => container.querySelector<HTMLElement>('[data-action="todo-later"]')!.click());
    assert.deepEqual(rows(), ['a1b2c3:merge itSun 11/29 09:00']);
    await until('2026-11-29T08:59:59');
    assert.deepEqual(rows(), ['a1b2c3:merge ittoday 09:00'], 'the night over: by its day again');
    await until('2026-11-29T09:00:00');
    assert.deepEqual(rows(), ['a1b2c3:merge itdue today 09:00']);
    assert.equal(container.querySelector('[data-action="todo-later"]'), null);
  });

  it('counts what waits at a Desk: its blocked agents, its orchestrator waiting itself, its items due now', () => {
    const s: AppState = structuredClone(recorded);
    s.orchestrators[0].agents!.push('p6'); // blocked
    const o = s.orchestrators[0]; // personal: its agents p1, p3, p4 (idle)
    setAppState(s);
    assert.equal(needsYou(o, s, NOW), 1);
    o.todos = [item('a', 'now'), item('b', 'later', { due: NOW + 1 })];
    assert.equal(needsYou(o, s, NOW), 2);
    assert.equal(needsYou(o, s, NOW + 1), 3, 'come due');
    // an agent of its account at a prompt
    s.workspaces.flatMap((w) => w.tabs.flatMap((t) => t.panes)).find((p) => p.paneId === 'p4')!.agent!.status = 'blocked';
    setAppState(s);
    assert.equal(needsYou(o, s, NOW), 3);
    // a headless one with its question
    const hl: AppState = structuredClone(recorded);
    const h = hl.orchestrators[0];
    h.paneId = 'hl:personal';
    h.mode = 'headless';
    h.headless = { status: 'blocked', completionSeq: 0, pending: { id: 'q', questions: [] }, usage: null, warnings: [], model: '', activeModel: '', models: [], compact: null };
    setAppState(hl);
    assert.equal(needsYou(h, hl, NOW), 1);
  });
});
