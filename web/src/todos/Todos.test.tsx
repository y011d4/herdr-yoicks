// @vitest-environment happy-dom
import { useState, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, it, vi } from 'vitest';
import assert from 'node:assert/strict';
import { clearToasts, getToasts } from '../shared/notify.ts';
import { setAppState, setDeskChat, setTopic, store } from '../shared/store.ts';
import { WIDE_QUERY } from '../theme.ts';
import { snoozeChoices, UNDO_WINDOW } from './todos.ts';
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
const DISK_FULL = { error: { code: 'error', message: 'could not save the to-do list: disk full' } };
const DELETE_A = 'DELETE /api/orchestrators/personal/todos/a1b2c3';

// The bridge: every request waits until the test answers it.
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
const two = (): Promise<void> => show(desk([item('a1b2c3', 'merge it'), item('d4e5f6', 'log in')]));
const row = (id: string): HTMLElement => container.querySelector<HTMLElement>(`[data-todo="${id}"]`)!;
const menu = (): HTMLElement | null => container.querySelector<HTMLElement>('[role="menu"]');
const open = (id = 'a1b2c3'): Promise<void> => fire(() => row(id).click());
const choose = (action: string): Promise<void> => fire(() => menu()!.querySelector<HTMLElement>(`[data-action="${action}"]`)!.click());
// its items, each divider between them a "—"
const items = (): string[] => [...menu()!.querySelectorAll<HTMLElement>('[role="menuitem"], .mantine-Menu-divider')]
  .map((b) => b.getAttribute('role') === 'menuitem' ? b.querySelector('.mantine-Menu-itemLabel')!.textContent! : '—');
// an item as it shows: `<id>:<its text>` (not its buttons'), or once acted on `<id>~<its line>` (not Undo)
const rows = (): string[] => [...container.querySelectorAll<HTMLElement>('.desk-todo')].map((r) => {
  const c = r.cloneNode(true) as HTMLElement;
  for (const b of c.querySelectorAll(r.dataset.todoUndo != null ? '[data-action], [aria-hidden]' : '[data-action]')) b.remove(); // a line's mark too
  return r.dataset.todoUndo != null ? `${r.dataset.todoUndo}~${c.textContent}` : `${r.dataset.todo}:${c.textContent}`;
});
const check = (id: string): Promise<void> => fire(() => row(id).querySelector<HTMLElement>('[data-action="todo-check"]')!.click());
const undoOf = (id: string): HTMLElement | null => container.querySelector<HTMLElement>(`[data-todo-undo="${id}"] [data-action="todo-undo"]`);
const pass = (ms: number): Promise<void> => fire(() => { vi.advanceTimersByTime(ms); });
const sent = (): string[] => reqs.map((r) => `${r.method} ${r.url}`);
const toasts = (): string[] => getToasts().map((t) => `${t.title}: ${t.body}`);
const key = (k: string, on = document.activeElement!): Promise<void> =>
  fire(() => { on.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })); });
// Mantine puts the focus back 10 ms after its menu closes
const refocused = (): Promise<void> => fire(() => new Promise<void>((res) => { setTimeout(res, 30); }));

beforeEach(() => {
  reqs = [];
  unmount = async () => {};
  vi.stubGlobal('fetch', (url: string, init: RequestInit = {}) => new Promise((res) => {
    reqs.push({ method: init.method ?? 'GET', url, body: init.body as string | undefined, answer: (status, body) => res({ ok: status < 400, status, json: async () => body }) });
  }));
  clearToasts();
  setAppState(structuredClone(recorded));
});
afterEach(async () => {
  await unmount();
  // nothing left in an undo window for the next test (what it sends, the next State, without the item, ends)
  if (vi.isFakeTimers()) vi.runOnlyPendingTimers();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('Todos', () => {
  it('draws nothing without items', async () => {
    await show(desk([]));
    assert.equal(container.querySelector('.desk-todos'), null);
  });

  describe('a list', () => {
    beforeEach(() => show(desk([
      item('a1b2c3', 'merge PR #119', { agent: 'w-todo', url: 'https://github.com/o/r/pull/119' }),
      item('d4e5f6', 'delete ~/backup.tgz', { due: at('2026-11-28T09:00:00') }),
      item('0a0b0c', 'run /login in side', { due: at('2026-11-27T09:00:00') }),
    ])));

    it('lists the items due now with their worker, their link (a PR by its repository and number) and their due', () => {
      assert.deepEqual(rows(), ['a1b2c3:merge PR #119w-todor#119 ↗', '0a0b0c:run /login in sidedue today 09:00']);
    });

    it('opens a link in a new tab, with no opener', () => {
      const link = container.querySelector<HTMLAnchorElement>('[data-link="r#119"]')!;
      assert.deepEqual(['href', 'target', 'rel'].map((a) => link.getAttribute(a)), ['https://github.com/o/r/pull/119', '_blank', 'noopener noreferrer']);
    });

    it('marks a due that has come as past', () => {
      assert.equal(container.querySelector<HTMLElement>('[data-todo="0a0b0c"] [data-due]')!.dataset.due, 'past');
    });

    it('keeps the items due later under Later, closed until tapped', async () => {
      const later = container.querySelector<HTMLElement>('[data-action="todo-later"]')!;
      assert.equal(later.textContent, 'Later (1) ›');
      await fire(() => later.click());
      assert.equal(later.getAttribute('aria-expanded'), 'true');
      assert.deepEqual(rows().slice(2), ['d4e5f6:delete ~/backup.tgztomorrow 09:00']);
    });
  });

  it('shows its note as a dim line under its text, cut at two lines and whole on hover, none without one', async () => {
    await show(desk([item('a1b2c3', 'merge it', { note: 'the release waits on it' }), item('d4e5f6', 'log in')]));
    const note = row('a1b2c3').querySelector<HTMLElement>('[data-todo-note]')!;
    assert.deepEqual([note.textContent, note.title, note.dataset.lineClamp], ['the release waits on it', 'the release waits on it', 'true']);
    assert.ok(note.previousElementSibling?.textContent === 'merge it', 'under its text');
    assert.equal(row('d4e5f6').querySelector('[data-todo-note]'), null);
  });

  describe("Show in chat, where the Desk's chat on show has the post an item came from", () => {
    const owner = {};
    let screen: HTMLElement;
    let post: HTMLElement;
    let scrolled = vi.fn();
    let closed: (boolean | undefined)[];
    beforeEach(async () => {
      const o = desk([item('a1b2c3', 'merge it', { source: 'toolu_1' }), item('d4e5f6', 'log in'), item('0a0b0c', 'older', { source: 'toolu_9' })]);
      const call: TimelineItem = { kind: 'tool_use', id: 'toolu_1', name: 'mcp__yoicks__todo', summary: '', todos: null, ask: null, sidechain: false, ts: null };
      setDeskChat(owner, { desk: o.name, items: conversationItems([{ kind: 'user', text: 'what is left?', sidechain: false, ts: null }, call,
        { kind: 'assistant', text: '<!-- thread w-review: PR #1 -->\nPR #1 is ready to merge.', sidechain: false, ts: null }], new Map()) }); // w-review: p3's herdr name
      screen = document.body.appendChild(document.createElement('div'));
      screen.id = 'screen';
      post = screen.appendChild(document.createElement('div')).appendChild(document.createElement('div'));
      post.parentElement!.className = 'chat-log';
      post.dataset.quote = quoteLine('you', 'PR #1 is ready to merge.');
      scrolled = vi.fn();
      Element.prototype.scrollIntoView = scrolled;
      location.hash = '#/desk/personal';
      closed = [];
      setAppState({ ...structuredClone(recorded), orchestrators: [o] });
      ({ container, unmount } = await render(<Todos o={o} now={NOW} close={(f) => closed.push(f)} />));
    });
    afterEach(() => {
      setDeskChat(owner, null);
      screen.remove();
    });

    it('is in its menu, last', async () => {
      await open();
      assert.deepEqual(items(), ['Mark done', 'DismissNot needed: no follow-up', '—', 'Snooze…Remind me later', '—', 'Show in chatThe post it came from']);
    });

    it('closes the drawer of Desks first, the focus left where it is, then scrolls to the post and marks it on the next frame', async () => {
      await open();
      await choose('todo-show');
      assert.deepEqual(closed, [false]);
      await fire(() => new Promise((r) => requestAnimationFrame(r)));
      assert.ok(scrolled.mock.instances[0] === post && post.dataset.flash === '');
    });

    it.each(['d4e5f6', '0a0b0c'])("isn't in the menu of %s, from before or not in the chat", async (id) => {
      await open(id);
      const m = container.querySelector(`[data-todo-menu="${id}"]`);
      assert.ok(m && !m.querySelector('[data-action="todo-show"]'));
    });

    it("says so for a post gone from the chat on show (a reload's shorter tail), the drawer left open", async () => {
      post.remove();
      await open();
      await choose('todo-show');
      assert.deepEqual([closed, getToasts().at(-1)?.title], [[], 'Not in this chat']);
    });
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
      assert.ok(container.querySelector('[role="menu"]') === null, "its own click, not the row's menu");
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

  it("opens the worker's drawer by its herdr name on a phone, not the item's menu", async () => {
    fakeMedia(WIDE_QUERY, false);
    await show(desk([item('a1b2c3', 'merge it', { agent: 'w-review' })])); // p3's name in the recording
    location.hash = '#/desk/personal';
    await fire(() => container.querySelector<HTMLElement>('[data-agent="w-review"]')!.click());
    assert.equal(location.hash, '#/pane/p3');
    assert.equal(menu(), null);
  });

  describe('its menu', () => {
    let asked: number;
    const withAsk = async (o: OrchestratorView): Promise<void> => {
      asked = 0;
      ({ container, unmount } = await render(<Todos o={o} now={NOW} ask={() => { asked++; }} />));
    };

    it('opens at a tap, Mark done and Dismiss, then Snooze…', async () => {
      await show(desk([item('a1b2c3', 'merge it')]));
      assert.equal(menu(), null);
      await open();
      assert.deepEqual(items(), ['Mark done', 'DismissNot needed: no follow-up', '—', 'Snooze…Remind me later']);
    });

    it('has Ask the orchestrator last where the Desk has a composer, which closes it', async () => {
      await withAsk(desk([item('a1b2c3', 'merge it')]));
      await open();
      assert.deepEqual(items(), ['Mark done', 'DismissNot needed: no follow-up', '—', 'Snooze…Remind me later', '—', 'Ask the orchestrator']);
      await choose('todo-ask');
      assert.deepEqual([asked, menu()], [1, null]);
    });

    it("has Ask the orchestrator off while the Desk's question is open", async () => {
      const o = desk([item('a1b2c3', 'merge it')]);
      o.headless = { ...structuredClone(recorded.orchestrators[0]).headless!, pending: { id: 'q', questions: [] } } as OrchestratorView['headless'];
      await withAsk(o);
      await open();
      const ask = menu()!.querySelector<HTMLButtonElement>('[data-action="todo-ask"]')!;
      assert.deepEqual([ask.disabled, items()[5]], [true, 'Ask the orchestratorAnswer its question first']);
    });

    it.each(['Enter', ' '])('opens at %j on the item', async (k) => {
      await show(desk([item('a1b2c3', 'merge it')]));
      assert.equal(row('a1b2c3').tabIndex, 0);
      row('a1b2c3').focus();
      await key(k);
      assert.ok(menu());
    });

    it('takes the arrow keys', async () => {
      await show(desk([item('a1b2c3', 'merge it')]));
      row('a1b2c3').focus();
      await key('Enter');
      await key('ArrowDown', menu()!);
      assert.ok(document.activeElement === menu()!.querySelector('[data-action="todo-done"]'));
    });

    it('closes at Escape from inside it, the focus back on the item', async () => {
      await show(desk([item('a1b2c3', 'merge it')]));
      row('a1b2c3').focus();
      await key('Enter');
      await key('ArrowDown', menu()!);
      await key('Escape'); // Mantine's Escape is the dropdown's own
      assert.equal(menu(), null);
      await refocused();
      assert.ok(document.activeElement === row('a1b2c3'));
    });
  });

  describe('ticked off with ○', () => {
    beforeEach(async () => {
      vi.useFakeTimers();
      await two();
      await check('a1b2c3');
    });

    it('turns into a Done line with Undo, the focus on it, not its menu', () => {
      assert.deepEqual(rows(), ['a1b2c3~Done: merge it', 'd4e5f6:log in']);
      assert.equal(menu(), null);
      assert.ok(document.activeElement === undoOf('a1b2c3'), 'the focus, gone with ○, on Undo');
    });

    it('sends its DELETE once the undo window is over, nothing before', async () => {
      await pass(UNDO_WINDOW - 1);
      assert.deepEqual(reqs, []);
      await pass(1);
      assert.deepEqual(sent(), [DELETE_A]);
    });

    it('keeps its line, its Undo gone, once sent until the State push drops it', async () => {
      await pass(UNDO_WINDOW);
      assert.deepEqual([rows(), undoOf('a1b2c3')], [['a1b2c3~Done: merge it', 'd4e5f6:log in'], null]);
    });

    it('takes a 404 for one gone already, no error', async () => {
      await pass(UNDO_WINDOW);
      await fire(() => reqs[0].answer(404, { error: { code: 'not_found', message: 'no item' } }));
      assert.equal(getToasts().length, 0);
    });

    it('brings it back at a failure and says so', async () => {
      await pass(UNDO_WINDOW);
      await fire(() => reqs[0].answer(500, DISK_FULL));
      assert.deepEqual(toasts(), ['Could not tick it off: could not save the to-do list: disk full']);
      assert.deepEqual(rows(), ['a1b2c3:merge it', 'd4e5f6:log in']);
    });

    it('is put back by Undo as it was, the focus on it, nothing ever sent', async () => {
      await pass(UNDO_WINDOW - 1);
      await fire(() => undoOf('a1b2c3')!.click());
      assert.deepEqual(rows(), ['a1b2c3:merge it', 'd4e5f6:log in']);
      assert.ok(document.activeElement === row('a1b2c3'), 'the focus, gone with Undo, on the item');
      await pass(60_000);
      assert.deepEqual(reqs, []);
    });
  });

  it("ticks it off at ✓ (a mouse's, on hover) as at ○, not opening its menu", async () => {
    vi.useFakeTimers();
    await two();
    await fire(() => row('a1b2c3').querySelector<HTMLElement>('[data-action="todo-row-done"]')!.click());
    assert.equal(menu(), null);
    assert.deepEqual(rows(), ['a1b2c3~Done: merge it', 'd4e5f6:log in']);
    await pass(UNDO_WINDOW);
    assert.deepEqual(sent(), [DELETE_A]);
  });

  it('opens its menu at ⋯, whose Mark done ticks it off and closes it', async () => {
    vi.useFakeTimers();
    await two();
    await fire(() => row('d4e5f6').querySelector<HTMLElement>('[data-action="todo-more"]')!.click());
    assert.ok(container.querySelector('[data-todo-menu="d4e5f6"]') && menu());
    await choose('todo-done');
    assert.equal(menu(), null);
    assert.deepEqual(rows(), ['a1b2c3:merge it', 'd4e5f6~Done: log in']);
    await pass(UNDO_WINDOW);
    assert.deepEqual(sent(), ['DELETE /api/orchestrators/personal/todos/d4e5f6']);
  });

  it('gives each item acted on its own window and Undo', async () => {
    vi.useFakeTimers();
    await two();
    await check('a1b2c3');
    await pass(2_000);
    await check('d4e5f6');
    await fire(() => undoOf('d4e5f6')!.click());
    await pass(UNDO_WINDOW - 2_000);
    assert.deepEqual(reqs.map((r) => r.url), ['/api/orchestrators/personal/todos/a1b2c3'], "the first's window over, the second undone");
    await pass(60_000);
    assert.equal(reqs.length, 1);
  });

  it('keeps the lines of items acted on through a State push', async () => {
    vi.useFakeTimers();
    const o = desk([item('a1b2c3', 'merge it'), item('d4e5f6', 'log in')]);
    let push: (o: OrchestratorView) => void = () => {};
    const Live = (): ReactNode => { const [now, set] = useState(o); push = set; return <Todos o={now} now={NOW} />; };
    ({ container, unmount } = await render(<Live />));
    await check('a1b2c3');
    await check('d4e5f6');
    // the list as the bridge has it now, one more item on it
    await fire(() => push({ ...structuredClone(o), todos: [...structuredClone(o.todos!), item('0a0b0c', 'rotate it')] }));
    assert.deepEqual(rows(), ['a1b2c3~Done: merge it', 'd4e5f6~Done: log in', '0a0b0c:rotate it']);
  });

  describe('a done whose list is gone in its window (a drawer closed, another Desk on show)', () => {
    beforeEach(async () => {
      vi.useFakeTimers();
      await show(desk([item('a1b2c3', 'merge it')]));
      await check('a1b2c3');
      await unmount();
      unmount = async () => {};
      await pass(UNDO_WINDOW);
    });

    it('is sent once its window is over', () => {
      assert.deepEqual(sent(), [DELETE_A]);
    });

    it('is drawn on its way where its list is drawn again before the State push drops it', async () => {
      await show(desk([item('a1b2c3', 'merge it')]));
      assert.deepEqual(rows(), ['a1b2c3~Done: merge it']);
    });
  });

  describe('Dismiss', () => {
    beforeEach(async () => {
      vi.useFakeTimers();
      await two();
      await open();
      await choose('todo-dismiss');
    });

    it('sends the DELETE with ?dismiss=1 after the window, its line saying Dismissed, never done', async () => {
      assert.deepEqual(rows(), ['a1b2c3~Dismissed: merge it', 'd4e5f6:log in']);
      await pass(UNDO_WINDOW);
      assert.deepEqual(sent(), [`${DELETE_A}?dismiss=1`]);
    });

    it('brings it back at a failure and says so', async () => {
      await pass(UNDO_WINDOW);
      await fire(() => reqs[0].answer(500, DISK_FULL));
      assert.deepEqual(toasts(), ['Could not dismiss it: could not save the to-do list: disk full']);
      assert.deepEqual(rows(), ['a1b2c3:merge it', 'd4e5f6:log in']);
    });
  });

  describe('a finger on an item (a touch screen)', () => {
    // happy-dom lays nothing out: an item 300px wide, the actions a swipe left uncovers 216px
    beforeEach(() => {
      vi.useFakeTimers();
      vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) {
        return this.dataset.todoActs != null ? 216 : 300;
      });
    });
    afterEach(() => { vi.restoreAllMocks(); });
    const wrap = (id: string): HTMLElement => row(id).parentElement!;
    const sheet = (): HTMLElement | null => container.querySelector<HTMLElement>('[data-todo-sheet]');
    const acts = (id: string): HTMLElement => container.querySelector<HTMLElement>(`[data-todo-acts="${id}"]`)!;
    const actions = (el: HTMLElement): string[] => [...el.querySelectorAll<HTMLElement>('[data-action]')].map((b) => b.dataset.action!);
    const touch = (el: Element, type: string, x: number, y: number, t?: number): TouchEvent => {
      const p = new Touch({ identifier: 1, target: el, clientX: x, clientY: y });
      const e = new TouchEvent(type, { bubbles: true, cancelable: true, touches: type === 'touchend' ? [] : [p], changedTouches: [p] });
      if (t !== undefined) Object.defineProperty(e, 'timeStamp', { value: t });
      el.dispatchEvent(e);
      return e;
    };
    // a finger on `el` at time 0: each point `[x, y, ms]` a move, the last one where it lifts; returns that touchend
    const finger = async (el: Element, ...pts: [number, number, number][]): Promise<TouchEvent> => {
      await fire(() => { touch(el, 'touchstart', 100, 20, 0); });
      for (const [x, y, t] of pts.slice(0, -1)) await fire(() => { touch(el, 'touchmove', x, y, t); });
      let end!: TouchEvent;
      await fire(() => { end = touch(el, 'touchend', ...pts.at(-1)!); });
      return end;
    };
    // a finger held still on `el` past LONG_PRESS, its timer run, then lifted
    const press = async (el: Element): Promise<TouchEvent> => {
      await fire(() => { touch(el, 'touchstart', 100, 20, 0); });
      await pass(LONG_PRESS);
      let end!: TouchEvent;
      await fire(() => { end = touch(el, 'touchend', 100, 20, LONG_PRESS + 100); });
      return end;
    };

    it('has its sheet show its note in full and Show in chat where its menu has it', async () => {
      const note = 'the release waits on it, and the phone screens are the last thing to look at before the merge';
      const o = desk([item('a1b2c3', 'merge it', { note, source: 'toolu_1' })]);
      const owner = {};
      setDeskChat(owner, { desk: o.name, items: conversationItems([{ kind: 'tool_use', id: 'toolu_1', name: 'mcp__yoicks__todo', summary: '', todos: null, ask: null, sidechain: false, ts: null },
        { kind: 'assistant', text: 'PR #1 is ready to merge.', sidechain: false, ts: null }], new Map()) });
      try {
        ({ container, unmount } = await render(<Todos o={o} now={NOW} />));
        await press(row('a1b2c3'));
        assert.equal(sheet()!.querySelector('[data-sheet-note]')!.textContent, note);
        assert.deepEqual(actions(sheet()!), ['todo-done', 'todo-dismiss', 'todo-snooze', 'todo-show', 'sheet-cancel']);
      } finally {
        setDeskChat(owner, null);
      }
    });

    describe('a swipe right', () => {
      beforeEach(two);

      it('goes back short of DONE_AT of its width, no click after it', async () => {
        const end = await finger(row('d4e5f6'), [130, 22, 20], [160, 22, 40], [200, 22, 60]); // 100px: past it at 105
        assert.ok(end.defaultPrevented);
        assert.equal(row('d4e5f6').style.transform, '');
      });

      it('ticks it off past DONE_AT, sent after the undo window, no click after it', async () => {
        const end = await finger(row('a1b2c3'), [120, 21, 20], [160, 22, 40], [220, 24, 60]); // 120px
        assert.ok(end.defaultPrevented);
        assert.deepEqual([rows(), menu()], [['a1b2c3~Done: merge it', 'd4e5f6:log in'], null]);
        await pass(UNDO_WINDOW - 1);
        assert.deepEqual(reqs, []);
        await pass(1);
        assert.deepEqual(sent(), [DELETE_A]);
      });
    });

    describe('a drag', () => {
      let t: HTMLElement;
      // each event sent: whether it was cancelled
      let cancelled: boolean[];
      const send = (type: string, x: number, y: number): void => { cancelled.push(touch(t, type, x, y).defaultPrevented); };
      const across = (): Promise<void> => fire(() => { send('touchstart', 100, 20); send('touchmove', 104, 20); send('touchmove', 150, 20); });
      beforeEach(async () => {
        await show(desk([item('a1b2c3', 'merge it')]));
        t = row('a1b2c3');
        cancelled = [];
      });

      it("cancels a swipe's moves once it is one, not before (no scroll, no fling: Chrome would take the next tap to stop it)", async () => {
        await across();
        assert.deepEqual(cancelled, [false, false, true]);
      });

      it('moves the face with the finger, its done armed past DONE_AT and disarmed back under it', async () => {
        await across();
        assert.deepEqual([t.style.transform, wrap('a1b2c3').dataset.swipe, wrap('a1b2c3').hasAttribute('data-armed')], ['translateX(50px)', 'right', false]);
        await fire(() => { send('touchmove', 210, 20); });
        assert.deepEqual([t.style.transform, wrap('a1b2c3').hasAttribute('data-armed')], ['translateX(110px)', true]);
        await fire(() => { send('touchmove', 100, 20); });
        assert.equal(wrap('a1b2c3').hasAttribute('data-armed'), false);
      });

      it('puts the face back at a touchcancel', async () => {
        await across();
        await fire(() => { t.dispatchEvent(new TouchEvent('touchcancel', { bubbles: true })); });
        assert.equal(t.style.transform, '');
      });

      it("leaves a vertical drag's moves to the list's scroll", async () => {
        await fire(() => { send('touchstart', 100, 20); send('touchmove', 102, 40); send('touchmove', 160, 50); t.dispatchEvent(new TouchEvent('touchend', { bubbles: true, cancelable: true })); });
        assert.deepEqual(cancelled, [false, false, false]);
      });

      it('stays a scroll going down then across, held past a long press too', async () => {
        const end = await finger(t, [102, 40, 20], [180, 60, 40], [240, 60, LONG_PRESS + 200]);
        await pass(LONG_PRESS);
        assert.equal(end.defaultPrevented, false, "the list's");
        assert.deepEqual([t.style.transform, !!sheet(), !!menu(), rows()], ['', false, false, ['a1b2c3:merge it']]);
      });
    });

    describe('a swipe left', () => {
      const uncover = async (): Promise<void> => { await finger(row('a1b2c3'), [80, 20, 20], [20, 21, 40], [-200, 22, 60]); };
      const tapAct = (action: string): Promise<void> => fire(() => acts('a1b2c3').querySelector<HTMLElement>(`[data-action="${action}"]`)!.click());
      beforeEach(async () => {
        await two();
        await uncover();
      });

      it('uncovers Snooze, Dismiss and More, as far as its actions and no further', () => {
        assert.deepEqual([row('a1b2c3').style.transform, wrap('a1b2c3').dataset.swipe], ['translateX(-216px)', 'left']);
        assert.deepEqual([...acts('a1b2c3').querySelectorAll('button')].map((b) => `${b.dataset.action}:${b.textContent}`),
          ['swipe-snooze:Snooze', 'swipe-dismiss:Dismiss', 'swipe-more:More']);
      });

      it('puts them away at a tap on the item, which is no click (its menu stays shut)', async () => {
        const tap = await finger(row('a1b2c3'), [100, 20, 50]);
        assert.ok(tap.defaultPrevented);
        assert.equal(row('a1b2c3').style.transform, '');
      });

      it('puts them away at a tap elsewhere', async () => {
        await fire(() => { row('d4e5f6').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); });
        assert.equal(row('a1b2c3').style.transform, '');
      });

      it("shows Snooze's choices under the item, where the finger was, ✕ putting them away", async () => {
        await tapAct('swipe-snooze');
        const panel = container.querySelector<HTMLElement>('[data-snooze-panel="a1b2c3"]');
        assert.ok(panel !== null && wrap('a1b2c3').nextElementSibling === panel, 'its panel, next to the item');
        assert.deepEqual([...panel!.querySelectorAll<HTMLElement>('[data-snooze-at], [data-action="snooze-own"]')].map((b) => b.textContent),
          ['In 1 hourFri 11/27 13:00', 'In 3 hoursFri 11/27 15:00', 'This eveningFri 11/27 18:00', 'Tomorrow morningSat 11/28 09:00', 'Pick a date & time…›']);
        assert.equal(row('a1b2c3').style.transform, '', 'they went');
        await fire(() => panel!.querySelector<HTMLElement>('[data-action="snooze-cancel"]')!.click());
        assert.ok(container.querySelector('[data-snooze-panel]') === null);
      });

      it('opens its sheet at More, which Cancel closes', async () => {
        await tapAct('swipe-more');
        assert.ok(sheet());
        await fire(() => sheet()!.querySelector<HTMLElement>('[data-action="sheet-cancel"]')!.click());
        assert.ok(!sheet());
      });

      it('dismisses it at Dismiss, sent after the window', async () => {
        await tapAct('swipe-dismiss');
        assert.deepEqual(rows(), ['a1b2c3~Dismissed: merge it', 'd4e5f6:log in']);
        await pass(UNDO_WINDOW);
        assert.deepEqual(sent(), [`${DELETE_A}?dismiss=1`]);
      });

      it('brings it back as it was before the swipe at a failed Dismiss, no actions out and no offset', async () => {
        await tapAct('swipe-dismiss');
        await pass(UNDO_WINDOW);
        await fire(() => reqs[0].answer(500, { error: { code: 'error', message: 'disk full' } }));
        assert.deepEqual(rows(), ['a1b2c3:merge it', 'd4e5f6:log in']);
        const still = await finger(row('a1b2c3'), [100, 20, 50]);
        assert.equal(still.defaultPrevented, false, 'a tap is its click (its menu), not one putting actions away');
        await fire(() => { touch(row('a1b2c3'), 'touchstart', 100, 20); touch(row('a1b2c3'), 'touchmove', 140, 20); });
        assert.equal(row('a1b2c3').style.transform, 'translateX(40px)', 'a swipe from where it rests');
        await fire(() => { row('a1b2c3').dispatchEvent(new TouchEvent('touchcancel', { bubbles: true })); });
      });
    });

    describe('a long press', () => {
      let asked: number;
      beforeEach(async () => {
        vi.setSystemTime(NOW);
        asked = 0;
        ({ container, unmount } = await render(<Todos o={desk([item('a1b2c3', 'merge it'), item('d4e5f6', 'log in')])} now={NOW} ask={() => { asked++; }} />));
      });

      it("opens its sheet over the list, its menu's actions then Cancel, the pressed item as it was and no click after the lift", async () => {
        const t = row('a1b2c3');
        const end = await press(t);
        assert.ok(row('a1b2c3') === t && t.isConnected, 'the pressed item, not drawn anew');
        assert.ok(end.defaultPrevented, "its lift's click cancelled: the sheet under the finger would take it");
        assert.ok(!menu());
        assert.equal(sheet()!.dataset.todoSheet, 'a1b2c3');
        assert.deepEqual(actions(sheet()!), ['todo-done', 'todo-dismiss', 'todo-snooze', 'todo-ask', 'sheet-cancel']);
      });

      it('takes the first tap in its sheet, Mark done closing it with the focus on Undo', async () => {
        await press(row('a1b2c3'));
        await fire(() => sheet()!.querySelector<HTMLElement>('[data-action="todo-done"]')!.click());
        assert.ok(!sheet());
        assert.deepEqual(rows(), ['a1b2c3~Done: merge it', 'd4e5f6:log in']);
        assert.ok(document.activeElement === undoOf('a1b2c3'));
      });

      it('closes its sheet at Ask', async () => {
        await press(row('d4e5f6'));
        await fire(() => sheet()!.querySelector<HTMLElement>('[data-action="todo-ask"]')!.click());
        assert.deepEqual([asked, !!sheet()], [1, false]);
      });

      it("opens Snooze…'s choices right under it, in the sheet, a preset closing it", async () => {
        await press(row('d4e5f6'));
        const sn = sheet()!.querySelector<HTMLElement>('[data-action="todo-snooze"]')!;
        await fire(() => sn.click());
        const choices = sheet()!.querySelector<HTMLElement>('[data-snooze="d4e5f6"]');
        assert.ok(choices !== null && sn.nextElementSibling?.firstElementChild === choices, 'right under Snooze…, in the sheet');
        assert.deepEqual([sn.getAttribute('aria-expanded'), sn.textContent], ['true', 'Snooze…Remind me later▾']);
        assert.deepEqual(actions(sheet()!), ['todo-done', 'todo-dismiss', 'todo-snooze', 'snooze-own', 'todo-ask', 'sheet-cancel'], 'the presets (no data-action) and Pick a date & time… under it');
        await fire(() => [...choices!.querySelectorAll<HTMLElement>('[data-snooze-at]')].at(-1)!.click()); // tomorrow morning
        assert.ok(!sheet());
        assert.deepEqual(rows(), ['a1b2c3:merge it', 'd4e5f6~Snoozed until Sat 11/28 09:00: log in']);
      });

      it("isn't one after a move before LONG_PRESS", async () => {
        await finger(row('d4e5f6'), [100, 40, 100], [100, 40, LONG_PRESS + 100]);
        await pass(LONG_PRESS);
        assert.ok(!sheet());
      });
    });
  });

  describe('Snooze…', () => {
    const choices = (): HTMLElement | null => container.querySelector<HTMLElement>('[data-snooze="a1b2c3"]');
    const snoozeItem = (): HTMLElement => menu()!.querySelector<HTMLElement>('[data-action="todo-snooze"]')!;
    const presets = (): HTMLButtonElement[] => [...choices()!.querySelectorAll<HTMLButtonElement>('[data-snooze-at]')];
    const openOwn = async (): Promise<[HTMLInputElement, HTMLInputElement, HTMLElement]> => {
      await fire(() => choices()!.querySelector<HTMLElement>('[data-action="snooze-own"]')!.click());
      return [choices()!.querySelector<HTMLInputElement>('[data-snooze-day]')!, choices()!.querySelector<HTMLInputElement>('[data-snooze-time]')!,
        choices()!.querySelector<HTMLElement>('[data-action="snooze-at"]')!];
    };
    const own = async (day: string, time: string): Promise<void> => {
      const [d, t, go] = await openOwn();
      d.value = day;
      t.value = time;
      await fire(() => go.click());
    };
    beforeEach(async () => {
      vi.useFakeTimers();
      vi.setSystemTime(NOW);
      await two();
      await open();
      await fire(() => snoozeItem().click());
    });

    it('opens its choices right under it, as menu items (so the arrows go through them), the menu staying open', () => {
      assert.ok(menu() !== null && snoozeItem().nextElementSibling === choices());
      assert.equal(snoozeItem().getAttribute('aria-expanded'), 'true');
      assert.deepEqual(items(), ['Mark done', 'DismissNot needed: no follow-up', '—', 'Snooze…Remind me later',
        'In 1 hour', 'In 3 hours', 'This evening', 'Tomorrow morning', 'Pick a date & time…']);
      assert.deepEqual(presets().map((b) => b.textContent), ['In 1 hourFri 11/27 13:00', 'In 3 hoursFri 11/27 15:00', 'This eveningFri 11/27 18:00', 'Tomorrow morningSat 11/28 09:00']);
    });

    it('folds its choices at Snooze… again, the menu still open', async () => {
      await fire(() => snoozeItem().click());
      assert.ok(choices() === null && menu() !== null);
      assert.equal(snoozeItem().getAttribute('aria-expanded'), 'false');
    });

    it('puts it off at a preset, its line and the focus on Undo, then PATCH {due} after the window', async () => {
      await fire(() => presets()[1].click());
      assert.ok(choices() === null && menu() === null, 'closed');
      assert.deepEqual(rows(), ['a1b2c3~Snoozed until Fri 11/27 15:00: merge it', 'd4e5f6:log in']);
      assert.ok(document.activeElement === undoOf('a1b2c3'), 'the focus, gone with the menu, on Undo');
      await pass(UNDO_WINDOW);
      assert.deepEqual(reqs.map((r) => `${r.method} ${r.url} ${r.body}`), [`PATCH /api/orchestrators/personal/todos/a1b2c3 {"due":${at('2026-11-27T15:00:00')}}`]);
    });

    it('keeps its line once answered until the State has its new due, telling nothing else', async () => {
      await fire(() => presets()[1].click());
      await pass(UNDO_WINDOW);
      await fire(() => reqs[0].answer(200, { ok: true }));
      assert.deepEqual(rows(), ['a1b2c3~Snoozed until Fri 11/27 15:00: merge it', 'd4e5f6:log in']);
      const pushed = structuredClone(recorded);
      pushed.orchestrators[0].todos = [item('a1b2c3', 'merge it', { due: at('2026-11-27T15:00:00') }), item('d4e5f6', 'log in')];
      await unmount(); // drawn nowhere, the State ends it
      await fire(() => setAppState(pushed));
      await two();
      assert.deepEqual(rows(), ['a1b2c3:merge it', 'd4e5f6:log in']);
      assert.equal(getToasts().length, 0, 'its row said it');
    });

    it("opens a day and a time of its own only when asked, tomorrow morning's to start with", async () => {
      assert.equal(choices()!.querySelector('[data-snooze-form]'), null);
      const [day, time] = await openOwn();
      assert.ok(menu() !== null, 'the menu stays open');
      assert.deepEqual([day.type, day.value, day.min, time.value], ['date', '2026-11-28', '2026-11-27', '09:00']);
    });

    it.each([['2026-11-27', '11:00', 'Pick a time ahead.'], ['2026-11-27', '25:00', 'Pick a day, and a time as 18:30.'], ['', '20:30', 'Pick a day, and a time as 18:30.']])(
      'refuses its own day %j and time %j, saying %j', async (d, t, said) => {
        await own(d, t);
        assert.equal(choices()!.querySelector('[data-snooze-error]')?.textContent, said);
      });

    it('puts it off to its own day and time (24-hour) after the window', async () => {
      await own('2026-11-29', '2030');
      await pass(UNDO_WINDOW);
      assert.deepEqual(reqs.map((r) => r.body), [`{"due":${at('2026-11-29T20:30:00')}}`]);
    });

    it('brings it back at a failure and says so', async () => {
      await own('2026-11-29', '2030');
      await pass(UNDO_WINDOW);
      await fire(() => reqs[0].answer(500, DISK_FULL));
      assert.deepEqual(toasts(), ['Could not snooze it: could not save the to-do list: disk full']);
      assert.deepEqual(rows(), ['a1b2c3:merge it', 'd4e5f6:log in']);
    });
  });

  it("puts back only its own action at a request's failure, not one taken since (its own due's snooze over at once)", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    const due = snoozeChoices(NOW)[0].at;
    await show(desk([item('a1b2c3', 'merge it', { due })]));
    await fire(() => container.querySelector<HTMLElement>('[data-action="todo-later"]')!.click());
    await open();
    await choose('todo-snooze');
    await fire(() => menu()!.querySelector<HTMLElement>(`[data-snooze-at="${due}"]`)!.click());
    await pass(UNDO_WINDOW);
    assert.ok(container.querySelector('[data-todo-undo]') === null, 'snoozed to the due it has: itself at once');
    await check('a1b2c3');
    await fire(() => reqs[0].answer(500, { error: { code: 'error', message: 'disk full' } }));
    assert.deepEqual(getToasts().map((t) => t.title), ['Could not snooze it']);
    assert.ok(undoOf('a1b2c3') !== null, 'the done, still in its window');
    await pass(UNDO_WINDOW);
    assert.deepEqual(sent(), ['PATCH /api/orchestrators/personal/todos/a1b2c3', DELETE_A]);
  });

  it('refuses a preset the clock moved past with no tick (a phone just woken) under the choices, the menu staying open', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(at('2026-11-28T10:00:00')); // drawn at NOW, the day before: its tomorrow morning is past
    await show(desk([item('a1b2c3', 'merge it')]));
    await open();
    await choose('todo-snooze');
    await fire(() => [...menu()!.querySelectorAll<HTMLElement>('[data-snooze-at]')].at(-1)!.click()); // tomorrow morning, 11/28 09:00
    assert.ok(menu() !== null, 'still open');
    assert.equal(menu()!.querySelector('[data-snooze-error]')?.textContent, 'Pick a time ahead.');
    assert.deepEqual(rows(), ['a1b2c3:merge it']);
    await pass(UNDO_WINDOW);
    assert.deepEqual(reqs, []);
  });

  describe("the keyboard in Snooze…'s choices", () => {
    // Enter on the item, the arrows to Snooze…, its Enter (a button's click), the arrows on into its choices
    const toChoices = async (): Promise<HTMLElement> => {
      await show(desk([item('a1b2c3', 'merge it')]));
      row('a1b2c3').focus();
      await key('Enter');
      for (let i = 0; i < 3; i++) await key('ArrowDown', i ? document.activeElement! : menu()!);
      const snoozeItem = menu()!.querySelector<HTMLElement>('[data-action="todo-snooze"]')!;
      assert.ok(document.activeElement === snoozeItem, 'on Snooze…');
      await fire(() => snoozeItem.click());
      return snoozeItem;
    };
    const toDay = async (): Promise<HTMLInputElement> => {
      await toChoices();
      await fire(() => menu()!.querySelector<HTMLElement>('[data-action="snooze-own"]')!.click());
      const day = menu()!.querySelector<HTMLInputElement>('[data-snooze-day]')!;
      day.focus();
      return day;
    };

    it('the arrows go on from Snooze… into its choices, down to Pick a date & time…', async () => {
      await toChoices();
      await key('ArrowDown');
      assert.ok(document.activeElement === menu()!.querySelector('[data-snooze-at]'), 'on In 1 hour, right under it');
      for (let i = 0; i < 4; i++) await key('ArrowDown');
      assert.ok(document.activeElement === menu()!.querySelector('[data-action="snooze-own"]'));
    });

    it("a field keeps its arrows (its day's parts)", async () => {
      const day = await toDay();
      await key('ArrowDown');
      assert.ok(document.activeElement === day);
    });

    it('Escape in a field closes the menu, the focus back on the item', async () => {
      await toDay();
      await key('Escape');
      assert.ok(menu() === null);
      await refocused();
      assert.ok(document.activeElement === row('a1b2c3'));
    });
  });

  describe('Snooze… at 01:30', () => {
    let panel: HTMLElement;
    const presets = (): HTMLButtonElement[] => [...panel.querySelectorAll<HTMLButtonElement>('[data-snooze-at]')];
    beforeEach(async () => {
      vi.useFakeTimers();
      vi.setSystemTime(at('2026-11-29T01:30:00'));
      await show(desk([item('a1b2c3', 'merge it')]), Date.now());
      await open();
      await choose('todo-snooze');
      panel = container.querySelector<HTMLElement>('[data-snooze="a1b2c3"]')!;
    });

    it("names each preset's day, tomorrow morning that same day's 09:00", () => {
      assert.deepEqual(presets().map((b) => b.textContent), ['In 1 hourSun 11/29 02:30', 'In 3 hoursSun 11/29 04:30', 'Tomorrow morningSun 11/29 09:00', 'This eveningSun 11/29 18:00']);
    });

    it('starts a day of its own on that same morning', async () => {
      await fire(() => panel.querySelector<HTMLElement>('[data-action="snooze-own"]')!.click());
      assert.equal(panel.querySelector<HTMLInputElement>('[data-snooze-day]')!.value, '2026-11-29');
    });

    it("sends tomorrow morning as that same day's 09:00", async () => {
      await fire(() => presets()[2].click());
      assert.deepEqual(rows(), ['a1b2c3~Snoozed until Sun 11/29 09:00: merge it']);
      await pass(UNDO_WINDOW);
      assert.equal(reqs[0].body, `{"due":${at('2026-11-29T09:00:00')}}`);
    });
  });

  describe("Snooze…'s presets left open on the minute's clock", () => {
    const openSnooze = async (): Promise<void> => {
      await open();
      await choose('todo-snooze');
    };
    const presets = (): HTMLButtonElement[] => [...container.querySelectorAll<HTMLButtonElement>('[data-snooze-at]')];
    // what a pick puts it off to, as its row says; then undone, and its panel opened again
    const picked = async (i: number): Promise<string> => {
      await fire(() => presets()[i].click());
      const said = rows()[0];
      await fire(() => undoOf('a1b2c3')!.click());
      await openSnooze();
      return said;
    };
    beforeEach(async () => {
      vi.useFakeTimers();
      vi.setSystemTime(at('2026-11-29T01:30:10'));
      const o = desk([item('a1b2c3', 'merge it')]);
      const Live = (): ReactNode => <Todos o={o} now={useMinute()} />;
      ({ container, unmount } = await render(<Live />));
      await openSnooze();
    });

    it('say what each comes to as the clock goes on', async () => {
      assert.deepEqual(presets().map((b) => b.textContent), ['In 1 hourSun 11/29 02:31', 'In 3 hoursSun 11/29 04:31', 'Tomorrow morningSun 11/29 09:00', 'This eveningSun 11/29 18:00']);
      await pass(30 * 60_000);
      assert.deepEqual(presets().map((b) => b.textContent), ['In 1 hourSun 11/29 03:00', 'In 3 hoursSun 11/29 05:00', 'Tomorrow morningSun 11/29 09:00', 'This eveningSun 11/29 18:00']);
    });

    // the minute just turned, its tick not run yet; a tick a moment late: the clock is not behind (under 2 minutes)
    it.each([[at('2026-11-29T01:31:00') + 5], [at('2026-11-29T01:32:00') + 5]])('pick the time they show at %d, the clock not behind', async (t) => {
      vi.setSystemTime(t);
      assert.equal(await picked(1), 'a1b2c3~Snoozed until Sun 11/29 04:31: merge it');
      assert.deepEqual(reqs, [], 'undone');
    });

    it("pick a named one's time as shown where the clock is behind (a phone just woken), not the next day's", async () => {
      vi.setSystemTime(at('2026-11-29T07:00:10'));
      assert.equal(await picked(2), 'a1b2c3~Snoozed until Sun 11/29 09:00: merge it');
    });

    it('pick In 1 hour an hour from the tap where the clock is behind, not from when it was drawn', async () => {
      vi.setSystemTime(at('2026-11-29T07:00:10'));
      assert.equal(await picked(0), 'a1b2c3~Snoozed until Sun 11/29 08:01: merge it');
    });
  });

  describe('an item put off', () => {
    const until = (t: string): Promise<void> => pass(at(t) - Date.now());
    beforeEach(async () => {
      vi.useFakeTimers();
      vi.setSystemTime(at('2026-11-29T01:31:10'));
      const o = desk([item('a1b2c3', 'merge it', { due: at('2026-11-29T09:00:00') })]);
      const Live = (): ReactNode => <Todos o={o} now={useMinute()} />;
      ({ container, unmount } = await render(<Live />));
    });

    it('waits under Later, by its date at night', async () => {
      assert.deepEqual(rows(), []);
      await fire(() => container.querySelector<HTMLElement>('[data-action="todo-later"]')!.click());
      assert.deepEqual(rows(), ['a1b2c3:merge itSun 11/29 09:00']);
    });

    it('follows the clock with no State push, by its day once the night is over and due at its minute', async () => {
      await fire(() => container.querySelector<HTMLElement>('[data-action="todo-later"]')!.click());
      await until('2026-11-29T08:59:59');
      assert.deepEqual(rows(), ['a1b2c3:merge ittoday 09:00']);
      await until('2026-11-29T09:00:00');
      assert.deepEqual(rows(), ['a1b2c3:merge itdue today 09:00']);
      assert.equal(container.querySelector('[data-action="todo-later"]'), null);
    });
  });
});

describe('needsYou', () => {
  // personal: its agents p1, p3, p4 (idle), and p6 (blocked)
  const personal = (): [AppState, OrchestratorView] => {
    const s: AppState = structuredClone(recorded);
    s.orchestrators[0].agents!.push('p6');
    setAppState(s);
    return [s, s.orchestrators[0]];
  };

  it("counts its account's blocked agents", () => {
    const [s, o] = personal();
    assert.equal(needsYou(o, s, NOW), 1);
  });

  it('counts its items due now, one due later once it comes due', () => {
    const [s, o] = personal();
    o.todos = [item('a', 'now'), item('b', 'later', { due: NOW + 1 })];
    assert.deepEqual([needsYou(o, s, NOW), needsYou(o, s, NOW + 1)], [2, 3]);
  });

  it('counts an agent of its account at a prompt', () => {
    const [s, o] = personal();
    s.workspaces.flatMap((w) => w.tabs.flatMap((t) => t.panes)).find((p) => p.paneId === 'p4')!.agent!.status = 'blocked';
    setAppState(s);
    assert.equal(needsYou(o, s, NOW), 2);
  });

  it('counts its orchestrator waiting on its question', () => {
    const hl: AppState = structuredClone(recorded);
    const h = hl.orchestrators[0];
    h.paneId = 'hl:personal';
    h.headless = { ...h.headless!, status: 'blocked', completionSeq: 0, pending: { id: 'q', questions: [] }, deferred: [], usage: null, warnings: [], model: '', activeModel: '', models: [], compact: null };
    setAppState(hl);
    assert.equal(needsYou(h, hl, NOW), 1);
  });
});
