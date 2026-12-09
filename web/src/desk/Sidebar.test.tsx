// @vitest-environment happy-dom
// desk/Sidebar.tsx, the PC's left column: the rail of Desks, then the Desk on show's column (desk/DeskPanel.tsx) and its
// handle, holding still while a finger is down; and the counts of a Desk's items acted on (todos/Todos.tsx), rail and
// column together. The recorded State: personal (p4, running; its account p1 p3 p4) and work (stopped, its account
// unknown: every agent); agents p1 (working) p7 (unknown) p6 (blocked, its account no Desk's) p3 (done).
import { afterEach, beforeEach, describe, it, vi } from 'vitest';
import assert from 'node:assert/strict';
import { act } from 'react';
import { clearToasts, getToasts } from '../shared/notify.ts';
import { setAppState, store } from '../shared/store.ts';
import { WIDE_QUERY } from '../theme.ts';
import { snoozeChoices, UNDO_WINDOW } from '../todos/todos.ts';
import type { AppState, TodoItem } from '../types.ts';
import { settingsDesk } from '../app/nav.ts';
import { Sidebar } from './Sidebar.tsx';
import { state as recorded } from '../../test/contract.gen.ts';
import { fakeMedia, fire, render } from '../../test/render.ts';

const fresh = (): AppState => structuredClone(recorded);
const settle = (): Promise<void> => act(async () => { await new Promise((r) => setTimeout(r, 20)); });
const item = (id: string, text: string, due: number | null = null): TodoItem => ({ id, text, agent: null, url: null, due, createdAt: Date.now() - 60_000, note: null, source: null });

let unmount: (() => Promise<void>) | null = null;
let c: HTMLElement;
async function show(desk: string | null, state: AppState | null): Promise<HTMLElement> {
  setAppState(state);
  const r = await render(<Sidebar dot={<div id="conn-dot" />} desk={desk} />);
  unmount = r.unmount;
  c = r.container;
  return c;
}
/** each Desk on the rail: its name, its square's letter, its dot's status, its count */
const desks = (): Array<[string, string, string, string]> => [...c.querySelectorAll<HTMLAnchorElement>('#desk-rail a.sidebar-desk')]
  .map((a) => [a.dataset.desk!, a.firstElementChild!.firstChild!.textContent!, a.querySelector<HTMLElement>('.status-dot')!.dataset.status!,
    a.querySelector('.desk-needs')?.textContent ?? '']);
const desk = (name: string): HTMLAnchorElement => c.querySelector<HTMLAnchorElement>(`a[data-desk="${name}"]`)!;
const marked = (): string[] => [...c.querySelectorAll<HTMLElement>('[aria-current="page"]')].map((e) => e.dataset.desk!);
const $ = (sel: string): HTMLElement => c.querySelector<HTMLElement>(sel)!;
const has = (sel: string): boolean => c.querySelector(sel) !== null;
const touch = (el: Element, type: string, fingers = 0) =>
  fire(() => el.dispatchEvent(new TouchEvent(type, { bubbles: true, touches: Array.from({ length: fingers }, () => ({ clientX: 0 }) as Touch) })));

beforeEach(async () => {
  location.hash = '#/desk/personal'; // the screen under it (a test may have opened Settings)
  await settle();
  store.seenDone = {};
  fakeMedia(WIDE_QUERY, true); // a PC: ⚙ is the rail's
  // the column's blocked rows read their screens: none with a prompt (AgentRow.test.tsx has those)
  vi.stubGlobal('fetch', async () => ({ ok: true, status: 200, json: async () => ({}) }));
});
afterEach(async () => {
  // nothing left in an undo window for the next test: sent, it ends with the State dropped below
  if (vi.isFakeTimers()) await act(async () => { vi.runOnlyPendingTimers(); });
  await unmount?.();
  unmount = null;
  setAppState(null);
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('Sidebar', () => {
  it("is the rail, then the Desk on show's column with its name at its top, then its handle (shared/Resize.tsx)", async () => {
    await show('personal', fresh());
    assert.deepEqual([...$('#sidebar').children].map((e) => e.id || e.getAttribute('role')), ['desk-rail', 'desk-panel', 'separator']);
    assert.equal($('#desk-panel-name').textContent, 'Personal');
  });

  it("has the app's mark at the rail's top, the dot it is given and ⚙ at its bottom, and no way to an agents list", async () => {
    await show('personal', fresh());
    const rail = $('#desk-rail');
    assert.equal(rail.getAttribute('aria-label'), 'Desks');
    assert.equal(rail.firstElementChild!.querySelector('img')!.getAttribute('alt'), 'Yoicks');
    assert.deepEqual([...rail.children].slice(-2).map((e) => e.id), ['conn-dot', 'btn-settings']);
    assert.ok(!has('a[href="#/agents"]'), 'each Desk lists its own');
  });

  it('opens Settings at ⚙', async () => {
    await show('personal', fresh());
    await fire(() => $('#btn-settings').click());
    assert.equal(location.hash, '#/settings');
  });

  describe('a Desk on the rail', () => {
    it('is one per orchestrator in config order, with its first letter, its dot and what waits there', async () => {
      const s = fresh();
      s.orchestrators[0].todos = [item('t1', 'Merge the PR')]; // due
      s.orchestrators[1].agents = ['p6', 'p7']; // p6 blocked
      await show('personal', s);
      assert.deepEqual(desks(), [['personal', 'P', 'idle', '1'], ['work', 'W', 'stopped', '1']]);
    });

    it('links to it, named by its label and its count, its label on hover and under its square', async () => {
      const s = fresh();
      s.orchestrators[0].todos = [item('t1', 'Merge the PR')];
      await show('personal', s);
      const a = desk('personal');
      assert.deepEqual([a.getAttribute('href'), a.getAttribute('aria-label'), a.title, a.lastElementChild!.textContent],
        ['#/desk/personal', 'Personal, 1 waiting on you', 'Personal', 'Personal']);
    });

    it('is named by its name without a label, with no count while nothing waits there', async () => {
      await show('personal', fresh());
      const a = desk('work');
      assert.deepEqual([a.title, a.lastElementChild!.textContent, a.getAttribute('aria-label'), desks()[1][3]], ['work', 'work', 'work', '']);
    });

    it('is marked while stopped', async () => {
      await show('personal', fresh());
      assert.ok(desk('work').hasAttribute('data-stopped') && !desk('personal').hasAttribute('data-stopped'));
    });

    it("has a label's first character in any script", async () => {
      const s = fresh();
      s.orchestrators[1].label = 'ワーク';
      await show('personal', s);
      assert.equal(desks()[1][1], 'ワ');
    });
  });

  describe('+ Add a Desk', () => {
    it('comes after the last Desk, a button and no link (it opens no Desk)', async () => {
      await show('personal', fresh());
      const add = $('#btn-desk-add');
      assert.ok(add.getAttribute('aria-label') === 'Add a Desk' && add.previousElementSibling === [...c.querySelectorAll('a.sidebar-desk')].at(-1));
      assert.equal(add.closest('a'), null);
    });

    it('opens Settings on the form for one more', async () => {
      await show('personal', fresh());
      // happy-dom tells a hash's change from a timer, which may come before or after act's own task: wait for it, once
      // the hash has changed (so it is on its way)
      const routed = new Promise((r) => addEventListener('hashchange', r, { once: true }));
      await fire(() => $('#btn-desk-add').click());
      assert.equal(location.hash, '#/settings');
      await act(async () => { await routed; });
      assert.equal(settingsDesk(), '+');
    });

    it("isn't there before the State", async () => {
      await show('personal', null);
      assert.ok(!has('#btn-desk-add'));
    });
  });

  it.each([['personal', 'Personal'], ['work', 'work']])('marks %s on show, its column showing it', async (name, label) => {
    await show(name, fresh());
    assert.deepEqual([marked(), $('#desk-panel-name').textContent], [[name], label]);
  });

  it('marks none with no Desk on show, its column staying, empty but Other', async () => {
    await show(null, fresh());
    assert.deepEqual(marked(), []);
    assert.ok(!has('#desk-panel-name') && has('#desk-panel'));
  });

  describe('an item acted on', () => {
    // the rail's badge, the column's Needs you, its Later
    const counts = (): string[] => [desks()[0][3], $('[data-panel="needs"]').firstElementChild!.textContent!, $('[data-action="todo-later"]').textContent!];
    const undo = (id: string): Promise<void> => fire(() => $(`[data-todo-undo="${id}"] [data-action="todo-undo"]`).click());
    const done = (id: string): Promise<void> => fire(() => $(`[data-todo="${id}"] [data-action="todo-check"]`).click());
    beforeEach(async () => {
      vi.useFakeTimers();
      clearToasts();
      const s = fresh();
      s.orchestrators[0].todos = [item('t1', 'Merge the PR'), item('t2', 'Log in'), item('t3', 'Rotate the key', Date.now() + 3_600_000)];
      await show('personal', s);
      assert.deepEqual(counts(), ['2', 'Needs you · 2', 'Later (1) ›']);
    });

    it('is out of every count at once when done, not once the undo window is over, its line with Undo in the list', async () => {
      await done('t1');
      assert.deepEqual(counts(), ['1', 'Needs you · 1', 'Later (1) ›']);
      assert.ok(has('[data-todo-undo="t1"]'));
    });

    it('is counted again at Undo', async () => {
      await done('t1');
      await undo('t1');
      assert.deepEqual(counts(), ['2', 'Needs you · 2', 'Later (1) ›']);
    });

    it('is out of the counts once snoozed, neither due now nor later until the State says so', async () => {
      await fire(() => $('[data-todo="t1"]').click());
      await fire(() => $('[data-todo-menu="t1"] [data-action="todo-snooze"]').click());
      await fire(() => $('[data-snooze="t1"] [data-snooze-at]').click());
      assert.deepEqual(counts(), ['1', 'Needs you · 1', 'Later (1) ›']);
    });

    it("is out of Later's count once dismissed, back in at Undo", async () => {
      await fire(() => $('[data-action="todo-later"]').click());
      await fire(() => $('[data-todo="t3"]').click());
      await fire(() => $('[data-todo-menu="t3"] [data-action="todo-dismiss"]').click());
      assert.deepEqual(counts(), ['2', 'Needs you · 2', 'Later (0) ▾']);
      await undo('t3');
      assert.deepEqual(counts(), ['2', 'Needs you · 2', 'Later (1) ▾']);
    });

    it('is counted again when its request failed', async () => {
      vi.stubGlobal('fetch', async () => ({ ok: false, status: 500, json: async () => ({ error: { code: 'error', message: 'disk full' } }) }));
      await done('t2');
      assert.deepEqual(counts(), ['1', 'Needs you · 1', 'Later (1) ›']);
      await fire(() => { vi.advanceTimersByTime(UNDO_WINDOW); });
      assert.deepEqual(getToasts().map((t) => t.title), ['Could not tick it off']);
      assert.deepEqual(counts(), ['2', 'Needs you · 2', 'Later (1) ›']);
    });
  });

  it('keeps items answered for out of the counts until the State shows them (a snooze at its new due), their Desk off screen meanwhile too', async () => {
    vi.useFakeTimers();
    const s = fresh();
    s.orchestrators[0].todos = [item('t1', 'Merge the PR'), item('t2', 'Log in')];
    await show('personal', s);
    await fire(() => $('[data-todo="t1"] [data-action="todo-check"]').click());
    await fire(() => $('[data-todo="t2"]').click());
    await fire(() => $('[data-todo-menu="t2"] [data-action="todo-snooze"]').click());
    const preset = $('[data-snooze="t2"] [data-snooze-at]');
    const due = Number(preset.dataset.snoozeAt);
    await fire(() => preset.click());
    await fire(() => { vi.advanceTimersByTime(UNDO_WINDOW); }); // both sent, both answered 200: the link is down, no push yet
    assert.equal(desks()[0][3], '', 'neither counted');
    await unmount!();
    await show('work', s); // their rows gone with personal's column
    assert.equal(desks()[0][3], '', 'still neither');
    const pushed = fresh();
    pushed.orchestrators[0].todos = [{ ...item('t2', 'Log in'), due }];
    await fire(() => setAppState(pushed));
    assert.equal(desks()[0][3], '', 't1 gone, t2 under Later');
    await unmount!();
    await show('personal', pushed);
    await fire(() => $('[data-action="todo-later"]').click());
    assert.deepEqual([$('[data-action="todo-later"]').textContent, c.querySelector('[data-todo-undo]')], ['Later (1) ▾', null], 'itself again, under Later');
  });

  describe('a sent request', () => {
    let s: AppState;
    let in1: number;
    let in3: number;
    const snooze = async (id: string, at: number): Promise<void> => {
      await fire(() => $(`[data-todo="${id}"]`).click());
      await fire(() => $(`[data-todo-menu="${id}"] [data-action="todo-snooze"]`).click());
      await fire(() => $(`[data-snooze="${id}"] [data-snooze-at="${at}"]`).click());
    };
    const pass = (): Promise<void> => fire(() => { vi.advanceTimersByTime(UNDO_WINDOW); }); // sent, answered: no push
    const lift = async (): Promise<void> => {
      await touch($('#desk-panel'), 'touchend');
      await act(async () => { vi.advanceTimersByTime(1); });
    };
    /** the State pushed with personal's items edited by `edit` */
    const push = (edit: (todos: TodoItem[]) => TodoItem[]): Promise<void> => {
      const next = structuredClone(s);
      next.orchestrators[0].todos = edit(next.orchestrators[0].todos!);
      return fire(() => setAppState(next));
    };
    beforeEach(async () => {
      vi.useFakeTimers();
      [in1, in3] = snoozeChoices(Date.now()).map((x) => x.at);
      s = fresh();
      s.orchestrators[0].todos = [item('t1', 'Merge the PR'), item('t2', 'Log in'), item('t3', 'Rotate the key', in1)];
      await show('personal', s);
      await fire(() => $('[data-action="todo-later"]').click());
    });

    it("ends at once for a snooze to the due it has (the State won't change, nor say so)", async () => {
      await snooze('t3', in1);
      await pass();
      assert.ok(!has('[data-todo-undo="t3"]') && has('[data-todo="t3"]'));
    });

    it('ends once the finger lifts for a done the State dropped under it, its line out of the count meanwhile', async () => {
      await fire(() => $('[data-todo="t1"] [data-action="todo-check"]').click());
      await pass();
      await touch($('#desk-panel'), 'touchstart', 1);
      await push((todos) => todos.filter((t) => t.id !== 't1'));
      assert.ok(has('[data-todo-undo="t1"]'), 'its line, not drawn anew under the finger');
      assert.equal($('[data-panel="needs"]').firstElementChild!.textContent, 'Needs you · 1');
      await lift();
      assert.ok(!has('[data-todo-undo="t1"]') && !has('[data-todo="t1"]'));
    });

    it('ends with the State for a snooze whose item the State has at another due (set elsewhere while the link was down)', async () => {
      await snooze('t2', in3);
      await pass();
      await push((todos) => todos.map((t) => (t.id === 't2' ? { ...t, due: in3 + 3_600_000 } : t)));
      assert.ok(!has('[data-todo-undo="t2"]') && has('[data-todo="t2"]'));
      assert.equal($('[data-action="todo-later"]').textContent, 'Later (2) ▾');
    });

    it('ends once the finger lifts for a snooze whose due was set elsewhere in its undo window, the list under the finger drawing the due it was snoozed from', async () => {
      await snooze('t2', in1);
      await touch($('#desk-panel'), 'touchstart', 1);
      await push((todos) => todos.map((t) => (t.id === 't2' ? { ...t, due: in3 + 7_200_000 } : t)));
      await pass();
      assert.ok(has('[data-todo-undo="t2"]'), 'its line, under the finger');
      await lift();
      assert.ok(!has('[data-todo-undo="t2"]') && has('[data-todo="t2"]'));
    });
  });

  it('holds the rail still while a finger is down, the latest State in the same #desk-rail after the last one lifts', async () => {
    await show(null, fresh());
    const rail = $('#desk-rail');
    const renamed = (l: string): AppState => { const s = fresh(); s.orchestrators[0].label = l; return s; };
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await touch(rail, 'touchstart', 1);
    await fire(() => setAppState(renamed('Pushed')));
    assert.equal(desk('personal').title, 'Personal');
    await touch(rail, 'touchend');
    assert.equal(desk('personal').title, 'Personal', 'not at once: a still tap\'s click lands first');
    await act(async () => { vi.runAllTimers(); });
    assert.equal(desk('personal').title, 'Pushed');
    assert.ok($('#desk-rail') === rail);
  });
});
