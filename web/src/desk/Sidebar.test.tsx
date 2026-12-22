// @vitest-environment happy-dom
// desk/Sidebar.tsx, the PC's left column: the rail of Desks, then the Desk on show's column (desk/DeskPanel.tsx) and its
// handle, holding still while a finger is down; and the counts of a Desk's items acted on (todos/Todos.tsx), rail and
// column together. On test/rows.ts's recorded State.

import assert from 'node:assert/strict';
import { act } from 'react';
import { afterEach, beforeEach, describe, it, vi } from 'vitest';
import { fire } from '../../test/render.ts';
import { bridge, cleanup, edited, fresh, item, mount, setup, touch, unmountAll, wait } from '../../test/rows.ts';
import { settingsDesk } from '../app/nav.ts';
import { getToasts } from '../shared/notify.ts';
import { setAppState } from '../shared/store.ts';
import { snoozeChoices, UNDO_WINDOW } from '../todos/todos.ts';
import type { AppState, TodoItem } from '../types.ts';
import { Sidebar } from './Sidebar.tsx';

let c: HTMLElement;
const show = async (desk: string | null, state: AppState | null): Promise<void> => {
  c = await mount(<Sidebar dot={<div id="conn-dot" />} desk={desk} />, state);
};
/** each Desk on the rail: its name, its square's letter, its dot's status, its count */
const desks = (): Array<[string, string, string, string]> =>
  [...c.querySelectorAll<HTMLAnchorElement>('#desk-rail a.sidebar-desk')].map((a) => [
    a.dataset.desk!,
    a.firstElementChild!.firstChild!.textContent!,
    a.querySelector<HTMLElement>('.status-dot')!.dataset.status!,
    a.querySelector('.desk-needs')?.textContent ?? '',
  ]);
const desk = (name: string): HTMLAnchorElement => c.querySelector<HTMLAnchorElement>(`a[data-desk="${name}"]`)!;
const marked = (): string[] =>
  [...c.querySelectorAll<HTMLElement>('[aria-current="page"]')].map((e) => e.dataset.desk!);
const $ = (sel: string): HTMLElement => c.querySelector<HTMLElement>(sel)!;
const has = (sel: string): boolean => c.querySelector(sel) !== null;
/** item `id` ticked off with its ✓ */
const done = (id: string): Promise<void> => fire(() => $(`[data-todo="${id}"] [data-action="todo-check"]`).click());
/** item `id` snoozed from its menu to `at`, else to its first choice */
const snooze = async (id: string, at?: number): Promise<void> => {
  await fire(() => $(`[data-todo="${id}"]`).click());
  await fire(() => $(`[data-todo-menu="${id}"] [data-action="todo-snooze"]`).click());
  await fire(() => $(`[data-snooze="${id}"] [data-snooze-at${at === undefined ? '' : `="${at}"`}]`).click());
};
const push = (edit: (s: AppState) => void): Promise<void> => fire(() => setAppState(edited(edit)));

beforeEach(async () => {
  setup(true); // a PC: ⚙ is the rail's
  await wait(); // the hash set as the screen under it (a test may have opened Settings)
});
afterEach(async () => {
  // nothing left in an undo window for the next test: sent, it ends with the State dropped below
  if (vi.isFakeTimers())
    await act(async () => {
      vi.runOnlyPendingTimers();
    });
  await cleanup();
});

describe('Sidebar', () => {
  describe('personal on show', () => {
    beforeEach(() => show('personal', fresh()));

    it("is the rail, then the Desk on show's column, then its handle (shared/Resize.tsx)", () => {
      assert.deepEqual(
        [...$('#sidebar').children].map((e) => e.id || e.getAttribute('role')),
        ['desk-rail', 'desk-panel', 'separator'],
      );
    });

    it("has the app's mark at the rail's top, the dot it is given and ⚙ at its bottom, and no way to an agents list", () => {
      const rail = $('#desk-rail');
      const ends = [
        rail.firstElementChild!.querySelector('img')!.getAttribute('alt'),
        ...[...rail.children].slice(-2).map((e) => e.id),
      ];
      assert.deepEqual([rail.getAttribute('aria-label'), ...ends], ['Desks', 'Yoicks', 'conn-dot', 'btn-settings']);
      assert.ok(!has('a[href="#/agents"]'), 'each Desk lists its own');
    });

    describe('a Desk on the rail', () => {
      it('is one per orchestrator in config order, with its first letter, its dot and what waits there', async () => {
        await push((s) => {
          s.orchestrators[0].todos = [item('t1', 'Merge the PR')]; // due
          s.orchestrators[1].agents = ['p6', 'p7']; // p6 blocked
        });
        assert.deepEqual(desks(), [
          ['personal', 'P', 'idle', '1'],
          ['work', 'W', 'stopped', '1'],
        ]);
      });

      it('links to it, named by its label and its count, its label on hover and under its square', async () => {
        await push((s) => {
          s.orchestrators[0].todos = [item('t1', 'Merge the PR')];
        });
        const a = desk('personal');
        assert.deepEqual(
          [a.getAttribute('href'), a.getAttribute('aria-label'), a.title, a.lastElementChild!.textContent],
          ['#/desk/personal', 'Personal, 1 waiting on you', 'Personal', 'Personal'],
        );
      });

      it('is named by its name without a label, with no count while nothing waits there', () => {
        const a = desk('work');
        assert.deepEqual(
          [a.title, a.lastElementChild!.textContent, a.getAttribute('aria-label'), desks()[1][3]],
          ['work', 'work', 'work', ''],
        );
      });

      it('has its color (Settings) on its square, none without one', async () => {
        await push((s) => {
          s.orchestrators[0].color = 'cyan';
        });
        assert.deepEqual(
          ['personal', 'work'].map((n) => (desk(n).firstElementChild as HTMLElement).dataset.deskColor),
          ['cyan', undefined],
        );
      });

      it('is marked while stopped', () =>
        assert.ok(desk('work').hasAttribute('data-stopped') && !desk('personal').hasAttribute('data-stopped')));

      it("has a label's first character in any script", async () => {
        await push((s) => {
          s.orchestrators[1].label = 'ワーク';
        });
        assert.equal(desks()[1][1], 'ワ');
      });
    });

    describe('+ Add a Desk', () => {
      it('comes after the last Desk, a button and no link (it opens no Desk)', () => {
        const add = $('#btn-desk-add');
        assert.ok(
          add.getAttribute('aria-label') === 'Add a Desk' &&
            add.previousElementSibling === [...c.querySelectorAll('a.sidebar-desk')].at(-1),
        );
        assert.equal(add.closest('a'), null);
      });

      it('opens Settings on the form for one more', async () => {
        // happy-dom tells a hash's change from a timer, which may come before or after act's own task: wait for it, once
        // the hash has changed (so it is on its way)
        const routed = new Promise((r) => addEventListener('hashchange', r, { once: true }));
        await fire(() => $('#btn-desk-add').click());
        assert.equal(location.hash, '#/settings');
        await act(async () => {
          await routed;
        });
        assert.equal(settingsDesk(), '+');
      });
    });
  });

  it('has no + Add a Desk before the State', async () => {
    await show('personal', null);
    assert.ok(!has('#btn-desk-add'));
  });

  it.each([
    ['personal', 'Personal'],
    ['work', 'work'],
  ])('marks %s on show, its column showing it', async (name, label) => {
    await show(name, fresh());
    assert.deepEqual([marked(), $('#desk-panel-name').textContent], [[name], label]);
  });

  it('marks none with no Desk on show, its column staying, empty but Other', async () => {
    await show(null, fresh());
    assert.ok(marked().length === 0 && !has('#desk-panel-name') && has('#desk-panel'));
  });

  describe('an item acted on', () => {
    // the rail's badge, the column's Needs you, its Later
    const counts = (): string[] => [
      desks()[0][3],
      $('[data-panel="needs"]').firstElementChild!.textContent!,
      $('[data-action="todo-later"]').textContent!,
    ];
    const undo = (id: string): Promise<void> =>
      fire(() => $(`[data-todo-undo="${id}"] [data-action="todo-undo"]`).click());
    beforeEach(async () => {
      vi.useFakeTimers();
      await show(
        'personal',
        edited((s) => {
          s.orchestrators[0].todos = [
            item('t1', 'Merge the PR'),
            item('t2', 'Log in'),
            item('t3', 'Rotate the key', Date.now() + 3_600_000),
          ];
        }),
      );
      assert.deepEqual(counts(), ['2', 'Needs you · 2', 'Later (1) ›']);
    });

    it('is out of every count at once when done, not once the undo window is over, its line with Undo in the list', async () => {
      await done('t1');
      assert.deepEqual([...counts(), has('[data-todo-undo="t1"]')], ['1', 'Needs you · 1', 'Later (1) ›', true]);
    });

    it('is counted again at Undo', async () => {
      await done('t1');
      await undo('t1');
      assert.deepEqual(counts(), ['2', 'Needs you · 2', 'Later (1) ›']);
    });

    it('is out of the counts once snoozed, neither due now nor later until the State says so', async () => {
      await snooze('t1');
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
      bridge.answer = { status: 500, body: { error: { code: 'error', message: 'disk full' } } };
      await done('t2');
      assert.deepEqual(counts(), ['1', 'Needs you · 1', 'Later (1) ›']);
      await fire(() => {
        vi.advanceTimersByTime(UNDO_WINDOW);
      });
      assert.deepEqual(
        getToasts().map((t) => t.title),
        ['Could not tick it off'],
      );
      assert.deepEqual(counts(), ['2', 'Needs you · 2', 'Later (1) ›']);
    });
  });

  it('keeps items answered for out of the counts until the State shows them (a snooze at its new due), their Desk off screen meanwhile too', async () => {
    vi.useFakeTimers();
    const s = edited((x) => {
      x.orchestrators[0].todos = [item('t1', 'Merge the PR'), item('t2', 'Log in')];
    });
    await show('personal', s);
    const due = snoozeChoices(Date.now())[0].at;
    await done('t1');
    await snooze('t2', due);
    await fire(() => {
      vi.advanceTimersByTime(UNDO_WINDOW);
    }); // both sent, both answered 200: the link is down, no push yet
    assert.equal(desks()[0][3], '', 'neither counted');
    await unmountAll();
    await show('work', s); // their rows gone with personal's column
    assert.equal(desks()[0][3], '', 'still neither');
    const pushed = edited((x) => {
      x.orchestrators[0].todos = [{ ...item('t2', 'Log in'), due }];
    });
    await fire(() => setAppState(pushed));
    assert.equal(desks()[0][3], '', 't1 gone, t2 under Later');
    await unmountAll();
    await show('personal', pushed);
    await fire(() => $('[data-action="todo-later"]').click());
    assert.deepEqual(
      [$('[data-action="todo-later"]').textContent, c.querySelector('[data-todo-undo]')],
      ['Later (1) ▾', null],
      'itself again, under Later',
    );
  });

  describe('a sent request', () => {
    let s: AppState;
    let in1: number;
    let in3: number;
    const pass = (): Promise<void> =>
      fire(() => {
        vi.advanceTimersByTime(UNDO_WINDOW);
      }); // sent, answered: no push
    const lift = async (): Promise<void> => {
      await touch($('#desk-panel'), 'touchend');
      await act(async () => {
        vi.advanceTimersByTime(1);
      });
    };
    /** the State pushed with personal's items edited by `edit` */
    const pushTodos = (edit: (todos: TodoItem[]) => TodoItem[]): Promise<void> => {
      const next = structuredClone(s);
      next.orchestrators[0].todos = edit(next.orchestrators[0].todos!);
      return fire(() => setAppState(next));
    };
    beforeEach(async () => {
      vi.useFakeTimers();
      [in1, in3] = snoozeChoices(Date.now()).map((x) => x.at);
      s = edited((x) => {
        x.orchestrators[0].todos = [
          item('t1', 'Merge the PR'),
          item('t2', 'Log in'),
          item('t3', 'Rotate the key', in1),
        ];
      });
      await show('personal', s);
      await fire(() => $('[data-action="todo-later"]').click());
    });

    it("ends at once for a snooze to the due it has (the State won't change, nor say so)", async () => {
      await snooze('t3', in1);
      await pass();
      assert.ok(!has('[data-todo-undo="t3"]') && has('[data-todo="t3"]'));
    });

    it('ends once the finger lifts for a done the State dropped under it, its line out of the count meanwhile', async () => {
      await done('t1');
      await pass();
      await touch($('#desk-panel'), 'touchstart', 1);
      await pushTodos((todos) => todos.filter((t) => t.id !== 't1'));
      assert.ok(has('[data-todo-undo="t1"]'), 'its line, not drawn anew under the finger');
      assert.equal($('[data-panel="needs"]').firstElementChild!.textContent, 'Needs you · 1');
      await lift();
      assert.ok(!has('[data-todo-undo="t1"]') && !has('[data-todo="t1"]'));
    });

    it('ends with the State for a snooze whose item the State has at another due (set elsewhere while the link was down)', async () => {
      await snooze('t2', in3);
      await pass();
      await pushTodos((todos) => todos.map((t) => (t.id === 't2' ? { ...t, due: in3 + 3_600_000 } : t)));
      assert.ok(!has('[data-todo-undo="t2"]') && has('[data-todo="t2"]'));
      assert.equal($('[data-action="todo-later"]').textContent, 'Later (2) ▾');
    });

    it('ends once the finger lifts for a snooze whose due was set elsewhere in its undo window, the list under the finger drawing the due it was snoozed from', async () => {
      await snooze('t2', in1);
      await touch($('#desk-panel'), 'touchstart', 1);
      await pushTodos((todos) => todos.map((t) => (t.id === 't2' ? { ...t, due: in3 + 7_200_000 } : t)));
      await pass();
      assert.ok(has('[data-todo-undo="t2"]'), 'its line, under the finger');
      await lift();
      assert.ok(!has('[data-todo-undo="t2"]') && has('[data-todo="t2"]'));
    });
  });

  it('holds the rail still while a finger is down, the latest State in the same #desk-rail after the last one lifts', async () => {
    await show(null, fresh());
    const rail = $('#desk-rail');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await touch(rail, 'touchstart', 1);
    await push((s) => {
      s.orchestrators[0].label = 'Pushed';
    });
    assert.equal(desk('personal').title, 'Personal');
    await touch(rail, 'touchend');
    assert.equal(desk('personal').title, 'Personal', "not at once: a still tap's click lands first");
    await act(async () => {
      vi.runAllTimers();
    });
    assert.equal(desk('personal').title, 'Pushed');
    assert.ok($('#desk-rail') === rail);
  });
});
