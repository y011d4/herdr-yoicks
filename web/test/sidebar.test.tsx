// @vitest-environment happy-dom
// ui/Sidebar.tsx, the PC's rail of Desks: at its top the app's name, the dot it is given and ⚙; a row per Desk in config
// order (its dot, its name, what waits there as a count, under them its agents' counts), the one on show marked; Other's
// agents, as rows; holding still while a finger is down. The recorded
// State: personal (p4, running; its account p1 p3 p4) and work (stopped, its account unknown: every agent); agents p1
// (working) p7 (unknown) p6 (blocked, its account no Desk's) p3 (done).
import { afterEach, beforeEach, describe, it, vi } from 'vitest';
import assert from 'node:assert/strict';
import { act } from 'react';
import { setAppState, store } from '../src/store.ts';
import { WIDE_QUERY } from '../src/theme.ts';
import type { AppState, TodoItem } from '../src/types.ts';
import { settingsDesk } from '../src/nav.ts';
import { Sidebar } from '../src/ui/Sidebar.tsx';
import { state as recorded } from './contract.gen.ts';
import { fakeMedia, fire, render } from './render.ts';

const fresh = (): AppState => structuredClone(recorded);
const settle = (): Promise<void> => act(async () => { await new Promise((r) => setTimeout(r, 20)); });
const item = (id: string, text: string): TodoItem => ({ id, text, agent: null, url: null, due: null, createdAt: Date.now() - 60_000 });

let unmount: (() => Promise<void>) | null = null;
async function show(hash: string, state: AppState | null): Promise<HTMLElement> {
  location.hash = hash;
  await settle();
  setAppState(state);
  const r = await render(<Sidebar dot={<div id="conn-dot" />} />);
  unmount = r.unmount;
  return r.container;
}
/** each Desk's row: its name, its dot's status, its count, its agents' counts (working, done, idle; a zero dimmed: 0-) */
const rows = (c: HTMLElement): Array<[string, string, string, string]> => [...c.querySelectorAll<HTMLAnchorElement>('a.sidebar-desk')]
  .map((a) => [a.dataset.desk!, a.querySelector<HTMLElement>('.status-dot')!.dataset.status!, a.querySelector('.desk-needs')?.textContent ?? '',
    [...a.querySelectorAll<HTMLElement>('.status-counts [data-count]')]
      .map((e) => e.textContent!.trim().split(' ')[0] + (e.classList.contains('opacity-40') ? '-' : '')).join(' ')]);
const marked = (c: HTMLElement): string[] => [...c.querySelectorAll<HTMLElement>('[aria-current="page"]')]
  .map((e) => e.dataset.desk ?? e.getAttribute('href')!);

beforeEach(() => {
  store.seenDone = {};
  fakeMedia(WIDE_QUERY, true); // a PC: ⚙ is the rail's
});
afterEach(async () => {
  await unmount?.();
  unmount = null;
  setAppState(null);
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('Sidebar', () => {
  it("has at its top the app's name, the dot it is given and ⚙", async () => {
    const c = await show('#/settings', fresh());
    const top = c.querySelector('#sidebar')!.firstElementChild!;
    assert.ok(top.textContent!.startsWith('Yoicks') && top.querySelector('#conn-dot') && top.querySelector('#btn-settings'));
    await fire(() => top.querySelector<HTMLElement>('#btn-settings')!.click());
    assert.equal(location.hash, '#/settings');
  });

  it('has a row per Desk in config order: its dot, its name, what waits there, and under them its agents as counts', async () => {
    const s = fresh();
    s.orchestrators[0].todos = [item('t1', 'Merge the PR')];
    s.orchestrators[1].agents = ['p6', 'p7'];
    const c = await show('#/settings', s);
    // personal: p1 working, p3 done, p4 idle, t1 due; work's account: p6 blocked (its count), p7 unknown (idle)
    assert.deepEqual(rows(c), [['personal', 'idle', '1', '1 1 1'], ['work', 'stopped', '1', '0- 0- 1']]);
    const personal = c.querySelector<HTMLAnchorElement>('a[data-desk="personal"]')!;
    assert.equal(personal.getAttribute('href'), '#/desk/personal');
    assert.equal(personal.querySelector('.mantine-NavLink-label')!.textContent, 'Personal');
    const work = c.querySelector<HTMLAnchorElement>('a[data-desk="work"]')!;
    assert.equal(work.querySelector('.mantine-NavLink-label')!.textContent, 'work', 'no label: its name');
    assert.match(work.style.color, /dimmed/, 'not running');
    assert.ok(!c.querySelector('.desk-todo') && [...c.querySelectorAll('.agent-row')].every((e) => e.closest('section.sidebar-other')),
      "neither what waits there nor its agents: those are its Desk's");
  });

  it('after the last Desk, + Add a Desk opens Settings on the form for one more; no Desk is marked by it', async () => {
    const c = await show('#/desk/personal', fresh());
    const add = c.querySelector<HTMLElement>('#btn-desk-add')!;
    assert.ok(add.textContent === '+Add a Desk' && add.previousElementSibling === [...c.querySelectorAll('a.sidebar-desk')].at(-1));
    assert.equal(add.closest('a'), null, 'a button, no link: it opens no Desk');
    // happy-dom tells a hash's change from a timer, which may come before or after act's own task: wait for it, once
    // the hash has changed (so it is on its way)
    const routed = new Promise((r) => addEventListener('hashchange', r, { once: true }));
    await fire(() => add.click());
    assert.equal(location.hash, '#/settings');
    await act(async () => { await routed; });
    assert.equal(settingsDesk(), '+');
    assert.deepEqual(marked(c), [], 'Settings is no Desk: none marked, nor the + itself');
    await unmount!();
    unmount = null;
    assert.equal((await show('#/desk/personal', null)).querySelector('#btn-desk-add'), null, 'not before the State');
  });

  it('has zeros under a Desk without agents, as tall as the others, and no count on it while nothing waits there', async () => {
    const s = fresh();
    s.orchestrators[1].agents = []; // work: none
    const c = await show('#/settings', s);
    assert.deepEqual(rows(c), [['personal', 'idle', '', '1 1 1'], ['work', 'stopped', '', '0- 0- 0-']]);
  });

  it('marks the Desk on show, and nothing on another screen', async () => {
    const c = await show('#/desk/personal', fresh());
    assert.deepEqual(marked(c), ['personal']);
    assert.ok(!c.querySelector('a[href="#/agents"]'), 'no way to an agents list: each Desk lists its own');
    location.hash = '#/settings';
    await settle();
    assert.deepEqual(marked(c), []);
    location.hash = '#/desk/work';
    await settle();
    assert.deepEqual(marked(c), ['work']);
  });

  it("lists under Other the agents no Desk's account lists, of every status, blocked first, as rows; none without them", async () => {
    const ids = (c: HTMLElement): string[] => [...c.querySelectorAll<HTMLElement>('section.sidebar-other .agent-row')].map((e) => e.dataset.paneId!);
    const c = await show('#/desk/personal', fresh());
    const other = c.querySelector<HTMLElement>('section.sidebar-other')!;
    assert.equal(other.querySelector('.sidebar-heading')!.textContent, 'Other');
    assert.deepEqual(ids(c), ['p6', 'p7'], 'p6 blocked, then p7 (unknown)');
    await fire(() => other.querySelector<HTMLElement>('.agent-row[data-pane-id="p6"]')!.click());
    assert.deepEqual([...other.querySelectorAll<HTMLElement>('[data-agent-more="p6"] [role="menuitem"]')].map((e) => e.dataset.action), ['herdr', 'show', 'stop'],
      "a click on a row opens its menu, a PC's: Open in herdr first; no Ask (no Desk's orchestrator has it)");
    await unmount!();
    const s = fresh();
    s.workspaces[1].tabs[0].panes[1].agent!.status = 'idle'; // p6: not blocked, still Other, after p7 (the newer change)
    assert.deepEqual(ids(await show('#/desk/personal', s)), ['p7', 'p6']);
    await unmount!();
    const t = fresh();
    t.orchestrators[0].agents!.push('p6', 'p7'); // personal's account: every agent is a Desk's
    assert.ok(!(await show('#/desk/personal', t)).querySelector('section.sidebar-other'));
  });

  it('holds still while a finger is down; the latest State shows after the last one lifts, in the same #sidebar', async () => {
    const c = await show('#/settings', fresh());
    const aside = c.querySelector('#sidebar')!;
    const touch = (type: string, fingers = 0) =>
      fire(() => aside.dispatchEvent(new TouchEvent(type, { bubbles: true, touches: Array.from({ length: fingers }, () => ({ clientX: 0 }) as Touch) })));
    const label = (): string => c.querySelector('a[data-desk="personal"] .mantine-NavLink-label')!.textContent!;
    const renamed = (l: string): AppState => { const s = fresh(); s.orchestrators[0].label = l; return s; };
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await touch('touchstart', 1);
    await fire(() => setAppState(renamed('Pushed')));
    assert.equal(label(), 'Personal');
    await touch('touchend');
    assert.equal(label(), 'Personal'); // not at once: a still tap's click lands first
    await act(async () => { vi.runAllTimers(); });
    assert.equal(label(), 'Pushed');
    assert.ok(c.querySelector('#sidebar') === aside, '#sidebar is the same element');
  });
});
