// @vitest-environment happy-dom
// desk/Sidebar.tsx, the PC's left column: the rail of Desks (the app's mark; a square per Desk in config order, its first
// letter, what waits there as a count, its dot, its name under it, the one on show marked; + Add a Desk; at its bottom
// the dot it is given and ⚙), then the Desk on show's column (desk/DeskPanel.tsx) and its handle; holding still while a finger is down.
// The recorded State: personal (p4, running; its account p1 p3 p4) and work (stopped, its account unknown: every
// agent); agents p1 (working) p7 (unknown) p6 (blocked, its account no Desk's) p3 (done).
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
const item = (id: string, text: string): TodoItem => ({ id, text, agent: null, url: null, due: null, createdAt: Date.now() - 60_000 });

let unmount: (() => Promise<void>) | null = null;
async function show(desk: string | null, state: AppState | null): Promise<HTMLElement> {
  setAppState(state);
  const r = await render(<Sidebar dot={<div id="conn-dot" />} desk={desk} />);
  unmount = r.unmount;
  return r.container;
}
/** each Desk on the rail: its name, its square's letter, its dot's status, its count */
const desks = (c: HTMLElement): Array<[string, string, string, string]> => [...c.querySelectorAll<HTMLAnchorElement>('#desk-rail a.sidebar-desk')]
  .map((a) => [a.dataset.desk!, a.firstElementChild!.firstChild!.textContent!, a.querySelector<HTMLElement>('.status-dot')!.dataset.status!,
    a.querySelector('.desk-needs')?.textContent ?? '']);
const marked = (c: HTMLElement): string[] => [...c.querySelectorAll<HTMLElement>('[aria-current="page"]')].map((e) => e.dataset.desk!);

beforeEach(async () => {
  location.hash = '#/desk/personal'; // the screen under it (a test may have opened Settings)
  await settle();
  store.seenDone = {};
  fakeMedia(WIDE_QUERY, true); // a PC: ⚙ is the rail's
  // the column's blocked rows read their screens: none with a prompt (dashboard.test.tsx has those)
  vi.stubGlobal('fetch', async () => ({ ok: true, status: 200, json: async () => ({}) }));
});
afterEach(async () => {
  await unmount?.();
  unmount = null;
  setAppState(null);
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('Sidebar', () => {
  it("is the rail, then the Desk on show's column; the rail has the app's mark at its top, the dot it is given and ⚙ at its bottom", async () => {
    const c = await show('personal', fresh());
    const side = c.querySelector('#sidebar')!;
    assert.deepEqual([...side.children].map((e) => e.id || e.getAttribute('role')), ['desk-rail', 'desk-panel', 'separator']); // its handle (shared/Resize.tsx)
    const rail = side.firstElementChild!;
    assert.equal(rail.getAttribute('aria-label'), 'Desks');
    assert.equal(rail.firstElementChild!.querySelector('img')!.getAttribute('alt'), 'Yoicks');
    assert.deepEqual([...rail.children].slice(-2).map((e) => e.id), ['conn-dot', 'btn-settings'], 'the dot and ⚙, last');
    assert.equal(c.querySelector('#desk-panel-name')!.textContent, 'Personal', "the Desk's column, its name at its top");
    await fire(() => c.querySelector<HTMLElement>('#btn-settings')!.click());
    assert.equal(location.hash, '#/settings');
  });

  it('has a Desk per orchestrator in config order: its first letter, its dot, what waits there; its name under it, a link to it', async () => {
    const s = fresh();
    s.orchestrators[0].todos = [item('t1', 'Merge the PR')];
    s.orchestrators[1].agents = ['p6', 'p7'];
    const c = await show('personal', s);
    // personal: t1 due; work's account: p6 blocked
    assert.deepEqual(desks(c), [['personal', 'P', 'idle', '1'], ['work', 'W', 'stopped', '1']]);
    const personal = c.querySelector<HTMLAnchorElement>('a[data-desk="personal"]')!;
    assert.equal(personal.getAttribute('href'), '#/desk/personal');
    assert.deepEqual([personal.getAttribute('aria-label'), personal.title, personal.lastElementChild!.textContent], ['Personal, 1 waiting on you', 'Personal', 'Personal']);
    const work = c.querySelector<HTMLAnchorElement>('a[data-desk="work"]')!;
    assert.deepEqual([work.title, work.lastElementChild!.textContent], ['work', 'work'], 'no label: its name');
    assert.ok(work.hasAttribute('data-stopped') && !personal.hasAttribute('data-stopped'), 'not running');
    s.orchestrators[1].agents = [];
    s.orchestrators[1].label = 'ワーク';
    await fire(() => setAppState(structuredClone(s)));
    assert.deepEqual(desks(c)[1], ['work', 'ワ', 'stopped', ''], 'nothing waits there: no count; a label in any script: its first character');
    assert.equal(c.querySelector<HTMLAnchorElement>('a[data-desk="work"]')!.getAttribute('aria-label'), 'ワーク');
  });

  it('after the last Desk, + Add a Desk opens Settings on the form for one more', async () => {
    const c = await show('personal', fresh());
    const add = c.querySelector<HTMLElement>('#btn-desk-add')!;
    assert.ok(add.getAttribute('aria-label') === 'Add a Desk' && add.previousElementSibling === [...c.querySelectorAll('a.sidebar-desk')].at(-1));
    assert.equal(add.closest('a'), null, 'a button, no link: it opens no Desk');
    // happy-dom tells a hash's change from a timer, which may come before or after act's own task: wait for it, once
    // the hash has changed (so it is on its way)
    const routed = new Promise((r) => addEventListener('hashchange', r, { once: true }));
    await fire(() => add.click());
    assert.equal(location.hash, '#/settings');
    await act(async () => { await routed; });
    assert.equal(settingsDesk(), '+');
    await unmount!();
    unmount = null;
    assert.equal((await show('personal', null)).querySelector('#btn-desk-add'), null, 'not before the State');
  });

  it('marks the Desk on show, and none without one; its column shows that Desk', async () => {
    const c = await show('personal', fresh());
    assert.deepEqual(marked(c), ['personal']);
    assert.ok(!c.querySelector('a[href="#/agents"]'), 'no way to an agents list: each Desk lists its own');
    await unmount!();
    const w = await show('work', fresh());
    assert.deepEqual(marked(w), ['work']);
    assert.equal(w.querySelector('#desk-panel-name')!.textContent, 'work');
    await unmount!();
    const none = await show(null, fresh());
    assert.deepEqual(marked(none), []);
    assert.ok(!none.querySelector('#desk-panel-name') && none.querySelector('#desk-panel'), 'the column stays, empty but Other');
  });

  it('an item done, dismissed or snoozed is out of every count at once, its line with Undo in the list; an Undo or a failed request counts it again', async () => {
    vi.useFakeTimers();
    clearToasts();
    const s = fresh();
    s.orchestrators[0].todos = [item('t1', 'Merge the PR'), item('t2', 'Log in'), { ...item('t3', 'Rotate the key'), due: Date.now() + 3_600_000 }];
    const c = await show('personal', s);
    const $ = (sel: string): HTMLElement => c.querySelector<HTMLElement>(sel)!;
    const undo = (id: string): Promise<void> => fire(() => $(`[data-todo-undo="${id}"] [data-action="todo-undo"]`).click());
    // the rail's badge, the column's Needs you, its Later
    const counts = (): string[] => [desks(c)[0][3], $('[data-panel="needs"]').firstElementChild!.textContent!, $('[data-action="todo-later"]').textContent!];
    assert.deepEqual(counts(), ['2', 'Needs you · 2', 'Later (1) ›']);
    await fire(() => $('[data-todo="t1"] [data-action="todo-check"]').click());
    assert.deepEqual(counts(), ['1', 'Needs you · 1', 'Later (1) ›'], 'done: at once, not once the undo window is over');
    assert.ok($('[data-todo-undo="t1"]'), 'its line, with Undo');
    await undo('t1');
    assert.deepEqual(counts(), ['2', 'Needs you · 2', 'Later (1) ›'], 'Undo: counted again');
    await fire(() => $('[data-todo="t1"]').click());
    await fire(() => $('[data-todo-menu="t1"] [data-action="todo-snooze"]').click());
    await fire(() => $('[data-snooze="t1"] [data-snooze-at]').click());
    assert.deepEqual(counts(), ['1', 'Needs you · 1', 'Later (1) ›'], 'snoozed: neither due now nor later until the State says so');
    await undo('t1');
    await fire(() => $('[data-action="todo-later"]').click());
    await fire(() => $('[data-todo="t3"]').click());
    await fire(() => $('[data-todo-menu="t3"] [data-action="todo-dismiss"]').click());
    assert.deepEqual(counts(), ['2', 'Needs you · 2', 'Later (0) ▾'], "dismissed: Later's count too");
    await undo('t3');
    assert.deepEqual(counts(), ['2', 'Needs you · 2', 'Later (1) ▾']);
    vi.stubGlobal('fetch', async () => ({ ok: false, status: 500, json: async () => ({ error: { code: 'error', message: 'disk full' } }) }));
    await fire(() => $('[data-todo="t2"] [data-action="todo-check"]').click());
    assert.deepEqual(counts(), ['1', 'Needs you · 1', 'Later (1) ▾']);
    await fire(() => { vi.advanceTimersByTime(UNDO_WINDOW); });
    assert.deepEqual(getToasts().map((t) => t.title), ['Could not tick it off']);
    assert.deepEqual(counts(), ['2', 'Needs you · 2', 'Later (1) ▾'], 'the request failed: counted again');
  });

  it('an item answered for stays out of the counts until the State shows it (a snooze at its new due), its Desk off screen meanwhile too', async () => {
    vi.useFakeTimers();
    const s = fresh();
    s.orchestrators[0].todos = [item('t1', 'Merge the PR'), item('t2', 'Log in')];
    let c = await show('personal', s);
    const $ = (sel: string): HTMLElement => c.querySelector<HTMLElement>(sel)!;
    await fire(() => $('[data-todo="t1"] [data-action="todo-check"]').click());
    await fire(() => $('[data-todo="t2"]').click());
    await fire(() => $('[data-todo-menu="t2"] [data-action="todo-snooze"]').click());
    const preset = $('[data-snooze="t2"] [data-snooze-at]');
    const due = Number(preset.dataset.snoozeAt);
    await fire(() => preset.click());
    await fire(() => { vi.advanceTimersByTime(UNDO_WINDOW); }); // both sent, both answered 200: the link is down, no push yet
    assert.equal(desks(c)[0][3], '', 'neither counted');
    await unmount!();
    c = await show('work', s); // their rows gone with personal's column
    assert.equal(desks(c)[0][3], '', 'still neither');
    const pushed = fresh();
    pushed.orchestrators[0].todos = [{ ...item('t2', 'Log in'), due }];
    await fire(() => setAppState(pushed));
    assert.equal(desks(c)[0][3], '', 't1 gone, t2 under Later');
    await unmount!();
    c = await show('personal', pushed);
    await fire(() => $('[data-action="todo-later"]').click());
    assert.deepEqual([$('[data-action="todo-later"]').textContent, c.querySelector('[data-todo-undo]')], ['Later (1) ▾', null], 'itself again, under Later');
  });

  it('a sent request ends as the State shows it: a snooze to its own due at once; under a finger, once it lifts; a due set since, too', async () => {
    vi.useFakeTimers();
    const [in1, in3] = snoozeChoices(Date.now());
    const s = fresh();
    s.orchestrators[0].todos = [item('t1', 'Merge the PR'), item('t2', 'Log in'), { ...item('t3', 'Rotate the key'), due: in1.at }];
    const c = await show('personal', s);
    const $ = (sel: string): HTMLElement => c.querySelector<HTMLElement>(sel)!;
    const has = (sel: string): boolean => c.querySelector(sel) !== null;
    const snooze = async (id: string, at: number): Promise<void> => {
      await fire(() => $(`[data-todo="${id}"]`).click());
      await fire(() => $(`[data-todo-menu="${id}"] [data-action="todo-snooze"]`).click());
      await fire(() => $(`[data-snooze="${id}"] [data-snooze-at="${at}"]`).click());
    };
    const pass = (): Promise<void> => fire(() => { vi.advanceTimersByTime(UNDO_WINDOW); }); // sent, answered: no push
    await fire(() => $('[data-action="todo-later"]').click());
    // snoozed to the due it has: the State won't change, nor say so
    await snooze('t3', in1.at);
    await pass();
    assert.ok(!has('[data-todo-undo="t3"]') && has('[data-todo="t3"]'), 'itself again');
    // done, the push dropping it while a finger is on the list: its line stays under the finger, out of the count
    await fire(() => $('[data-todo="t1"] [data-action="todo-check"]').click());
    await pass();
    const touch = (type: string, fingers = 0) => fire(() => $('#desk-panel').dispatchEvent(new TouchEvent(type, { bubbles: true,
      touches: Array.from({ length: fingers }, () => ({ clientX: 0 }) as Touch) })));
    await touch('touchstart', 1);
    const pushed = fresh();
    pushed.orchestrators[0].todos = [item('t2', 'Log in'), { ...item('t3', 'Rotate the key'), due: in1.at }];
    await fire(() => setAppState(pushed));
    assert.ok(has('[data-todo-undo="t1"]'), 'its line, not drawn anew under the finger');
    assert.equal($('[data-panel="needs"]').firstElementChild!.textContent, 'Needs you · 1');
    await touch('touchend');
    await act(async () => { vi.advanceTimersByTime(1); });
    assert.ok(!has('[data-todo-undo="t1"]') && !has('[data-todo="t1"]'), 'gone once it lifts');
    // snoozed, the State then has another due for it (set elsewhere while the link was down): the State's
    await snooze('t2', in3.at);
    await pass();
    const other = structuredClone(pushed);
    other.orchestrators[0].todos![0].due = in3.at + 3_600_000;
    await fire(() => setAppState(other));
    assert.ok(!has('[data-todo-undo="t2"]') && has('[data-todo="t2"]'), 'itself, under Later');
    assert.equal($('[data-action="todo-later"]').textContent, 'Later (2) ▾');
    // snoozed, another due set elsewhere in its undo window, a finger on the list as it is sent: its line stays under the
    // finger (the list still draws the due it was snoozed from), then the State's
    await snooze('t2', in1.at);
    await touch('touchstart', 1);
    const again = structuredClone(other);
    again.orchestrators[0].todos![0].due = in3.at + 7_200_000;
    await fire(() => setAppState(again));
    await pass();
    assert.ok(has('[data-todo-undo="t2"]'), 'its line, under the finger');
    await touch('touchend');
    await act(async () => { vi.advanceTimersByTime(1); });
    assert.ok(!has('[data-todo-undo="t2"]') && has('[data-todo="t2"]'), 'itself once it lifts');
  });

  it('holds still while a finger is down; the latest State shows after the last one lifts, in the same #desk-rail', async () => {
    const c = await show(null, fresh());
    const aside = c.querySelector('#desk-rail')!;
    const touch = (type: string, fingers = 0) =>
      fire(() => aside.dispatchEvent(new TouchEvent(type, { bubbles: true, touches: Array.from({ length: fingers }, () => ({ clientX: 0 }) as Touch) })));
    const label = (): string => c.querySelector<HTMLAnchorElement>('a[data-desk="personal"]')!.title;
    const renamed = (l: string): AppState => { const s = fresh(); s.orchestrators[0].label = l; return s; };
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await touch('touchstart', 1);
    await fire(() => setAppState(renamed('Pushed')));
    assert.equal(label(), 'Personal');
    await touch('touchend');
    assert.equal(label(), 'Personal'); // not at once: a still tap's click lands first
    await act(async () => { vi.runAllTimers(); });
    assert.equal(label(), 'Pushed');
    assert.ok(c.querySelector('#desk-rail') === aside, '#desk-rail is the same element');
  });
});
