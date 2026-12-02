// @vitest-environment happy-dom
// ui/DeskPanel.tsx, a PC's Desk column (from 1024px, in the sidebar beside the rail): its name, Needs you (its count), the
// orchestrator's question, the blocked agents as rows and the to-do list; then the other agents by urgency; then Other. An agent's row opens
// it in herdr on a PC, its menu Open in herdr, Show here, Ask the orchestrator and Stop agent… (Dashboard.tsx's AgentRow). The recorded State: personal (p4,
// running; its account p1 p3 p4) and work (stopped, its account unknown: every agent); agents p1 (working) p7 (unknown)
// p6 (blocked) p3 (done, herdr's name w-review).
import { afterEach, beforeEach, describe, it, vi } from 'vitest';
import assert from 'node:assert/strict';
import { act } from 'react';
import { modelLabel } from '../src/dashboard-group.ts';
import { draftKey, getQuote, setQuote } from '../src/drafts.ts';
import { clearToasts, getToasts } from '../src/notify.ts';
import { setAppState, store } from '../src/store.ts';
import { WIDE_QUERY } from '../src/theme.ts';
import { agentQuote, todoQuote } from '../src/transcript.ts';
import type { AppState, OrchestratorView, TodoItem } from '../src/types.ts';
import { DeskPanel } from '../src/ui/DeskPanel.tsx';
import { Modals } from '../src/ui/Modals.tsx';
import { state as recorded } from './contract.gen.ts';
import { fakeMedia, fire, render } from './render.ts';

const fresh = (): AppState => structuredClone(recorded);
const settle = (): Promise<void> => act(async () => { await new Promise((r) => setTimeout(r, 20)); });
const item = (id: string, text: string, due: number | null = null): TodoItem => ({ id, text, agent: null, url: null, due, createdAt: Date.now() - 60_000 });

let posts: string[];
let deletes: string[];
let unmount: (() => Promise<void>) | null = null;
let c: HTMLElement;
async function show(name: string | null, state: AppState): Promise<void> {
  setAppState(state);
  const r = await render(<DeskPanel name={name} />);
  unmount = r.unmount;
  c = r.container;
}
const ids = (sel: string): string[] => [...c.querySelectorAll<HTMLElement>(sel)].map((e) => e.dataset.paneId ?? e.dataset.todo!);
const head = (panel: string): string => c.querySelector(`[data-panel="${panel}"]`)!.firstElementChild!.textContent!;

beforeEach(() => {
  store.seenDone = {};
  posts = [];
  deletes = [];
  fakeMedia(WIDE_QUERY, true);
  vi.stubGlobal('fetch', (url: string, init: RequestInit = {}) => {
    if (init.method === 'POST') posts.push(url);
    if (init.method === 'DELETE') deletes.push(url);
    return Promise.resolve({ ok: true, status: 200, json: async () => ({ ok: true }) });
  });
  location.hash = '#/desk/personal';
});
afterEach(async () => {
  await unmount?.();
  unmount = null;
  setAppState(null);
  setQuote(draftKey('', 'personal'), '');
  clearToasts();
  vi.unstubAllGlobals();
});

describe('DeskPanel', () => {
  it('shows what needs you (its blocked agents as rows, its to-do list), then its other agents by urgency', async () => {
    const s = fresh();
    s.workspaces[0].tabs[0].panes[0].agent!.status = 'blocked'; // p1
    s.orchestrators[0].todos = [item('t1', 'Merge the PR'), item('t2', 'Later on', Date.now() + 3_600_000)];
    await show('personal', s);
    assert.equal(c.querySelector('aside#desk-panel')!.getAttribute('aria-label'), 'Personal: what needs you, and its agents');
    assert.equal(head('needs'), 'Needs you · 2'); // p1 and t1 (t2 is due later)
    assert.deepEqual(ids('[data-panel="needs"] .agent-row'), ['p1'], 'blocked: a row, not a chip');
    assert.deepEqual(ids('[data-panel="needs"] .desk-todo'), ['t1'], 'the one due later under Later');
    assert.ok(c.querySelector('[data-panel="needs"] [data-action="todo-later"]'));
    assert.deepEqual(ids('[data-panel="agents"] .agent-row'), ['p3', 'p4'], 'the rest (p1 is above): done, then idle');
    assert.deepEqual([...c.querySelectorAll<HTMLElement>('[data-panel="agents"] > :first-child .status-counts [data-count]')]
      .map((e) => `${e.textContent}${e.classList.contains('opacity-40') ? ' (dimmed)' : ''}`),
    ['0 working (dimmed)', '1 done', '1 idle'], 'its counts after the heading, each, a zero dimmed');
    assert.ok(!c.querySelector('aside#desk-panel a'), 'no link to a list: these are its agents');
  });

  it('has the Desk\'s name at its top; with no Desk on show, nothing of one', async () => {
    await show('personal', fresh());
    assert.equal(c.querySelector('#desk-panel-name')!.textContent, 'Personal');
    await unmount!();
    await show(null, fresh());
    assert.ok(!c.querySelector('#desk-panel-name') && !c.querySelector('[data-panel="needs"]') && !c.querySelector('[data-panel="agents"]'));
    assert.equal(c.querySelector('aside#desk-panel')!.getAttribute('aria-label'), 'Agents');
    assert.deepEqual(ids('[data-panel="other"] .agent-row'), ['p6', 'p7'], 'Other still');
  });

  it("lists under Other the agents no Desk's account lists, of every status, blocked first, as rows; none without them", async () => {
    await show('personal', fresh());
    const other = c.querySelector<HTMLElement>('[data-panel="other"]')!;
    assert.equal(other.firstElementChild!.textContent, 'Other');
    assert.ok(other === c.querySelector('aside#desk-panel')!.lastElementChild, "last, after the Desk's own");
    assert.deepEqual(ids('[data-panel="other"] .agent-row'), ['p6', 'p7'], 'p6 blocked, then p7 (unknown)');
    await fire(() => other.querySelector<HTMLElement>('.agent-row[data-pane-id="p6"]')!.click());
    assert.deepEqual([...other.querySelectorAll<HTMLElement>('[data-agent-more="p6"] [role="menuitem"]')].map((e) => e.dataset.action), ['herdr', 'show', 'stop'],
      "a click on a row opens its menu, a PC's: Open in herdr first; no Ask (no Desk's orchestrator has it)");
    await unmount!();
    const s = fresh();
    s.workspaces[1].tabs[0].panes[1].agent!.status = 'idle'; // p6: not blocked, still Other, after p7 (the newer change)
    await show('personal', s);
    assert.deepEqual(ids('[data-panel="other"] .agent-row'), ['p7', 'p6']);
    await unmount!();
    const t = fresh();
    t.orchestrators[0].agents!.push('p6', 'p7'); // personal's account: every agent is a Desk's
    await show('personal', t);
    assert.ok(!c.querySelector('[data-panel="other"]'));
  });

  it('says so when nothing waits and there are no agents', async () => {
    const s = fresh();
    s.orchestrators[0].agents = [];
    await show('personal', s);
    assert.equal(head('needs'), 'Needs you');
    assert.equal(c.querySelector('[data-panel="needs"]')!.textContent, 'Needs youNothing waits on you.');
    assert.match(c.querySelector('[data-panel="agents"]')!.textContent!, /^Agents0 working0 done0 idleNo agents\.$/);
  });

  it("lists a stopped Desk's agents (its account's); its items without Ask", async () => {
    const s = fresh();
    s.orchestrators[1].agents = ['p1', 'p3', 'p6', 'p7'];
    s.orchestrators[1].todos = [item('t3', 'Log in')];
    await show('work', s);
    assert.deepEqual(ids('[data-panel="needs"] .agent-row'), ['p6']);
    assert.deepEqual(ids('[data-panel="agents"] .agent-row'), ['p1', 'p3', 'p7'], 'working, done, then idle (p7 unknown)');
    await fire(() => c.querySelector<HTMLElement>('.desk-todo')!.click());
    assert.ok(c.querySelector('[data-action="todo-done"]') && !c.querySelector('[data-action="todo-ask"]'));
  });

  it("Ask quotes an item in its running Desk's composer, beside it: the Desk stays", async () => {
    const s = fresh();
    s.orchestrators[0].todos = [item('t1', 'Merge the PR')];
    await show('personal', s);
    await fire(() => c.querySelector<HTMLElement>('.desk-todo')!.click());
    await fire(() => c.querySelector<HTMLElement>('[data-action="todo-ask"]')!.click());
    assert.equal(getQuote(draftKey('', 'personal')), todoQuote(s.orchestrators[0].todos[0]));
    assert.equal(location.hash, '#/desk/personal');
  });

  it("a click, Enter or Space anywhere on an agent's row opens its menu: Open in herdr first, Show here (its drawer), Ask, Stop; no ⋮ at rest, its ⋯ (a mouse's, on hover or focus) the row's own click", async () => {
    await show('personal', fresh());
    const row = c.querySelector<HTMLElement>('.agent-row[data-pane-id="p3"]')!;
    assert.equal(row.getAttribute('role'), 'button');
    assert.ok(!row.querySelector('.row-more'), 'no ⋮ at rest');
    const more = row.querySelector<HTMLButtonElement>('button[data-action="agent-more"]')!;
    assert.deepEqual([...row.querySelectorAll('button')].map((b) => b.getAttribute('aria-label')), ['More: open, stop…'], 'its one button, shown by CSS');
    const menu = (): HTMLElement | null => c.querySelector<HTMLElement>('[data-agent-more="p3"]');
    await fire(() => more.click());
    assert.deepEqual([...menu()!.querySelectorAll('[role="menuitem"]')].map((e) => e.textContent), ['Open in herdr', 'Show here', 'Ask the orchestrator', 'Stop agent…']);
    assert.ok(menu()!.querySelectorAll('.mantine-Menu-divider').length === 1, 'Stop apart');
    assert.deepEqual(posts, [], 'the click opens the menu, nothing else');
    await fire(() => menu()!.querySelector<HTMLElement>('[data-action="herdr"]')!.click());
    await settle();
    assert.deepEqual(posts, ['/api/panes/p3/focus']);
    assert.deepEqual(getToasts().map((t) => t.title), ['Opened in herdr']);
    assert.equal(location.hash, '#/desk/personal', 'no drawer');
    for (const key of ['Enter', ' ']) {
      await fire(() => row.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })));
      assert.ok(menu(), `${JSON.stringify(key)} opens it`);
      await fire(() => row.click()); // and a click on the row closes it
      assert.ok(!menu());
    }
    await fire(() => row.click());
    await fire(() => menu()!.querySelector<HTMLElement>('[data-action="show"]')!.click());
    await settle();
    assert.equal(location.hash, '#/pane/p3');
    assert.equal(posts.length, 1, 'Show here: nothing sent');
  });

  it("a long press on an agent's row (a touch screen's) opens its menu's actions in a sheet, the row not drawn anew and its lift no click; the first tap in it is taken; across is the list's", async () => {
    fakeMedia(WIDE_QUERY, false); // a phone's: Open
    vi.useFakeTimers();
    try {
      await show('personal', fresh());
      const row = c.querySelector<HTMLElement>('.agent-row[data-pane-id="p3"]')!;
      const sheet = (): HTMLElement | null => c.querySelector<HTMLElement>('[data-agent-sheet="p3"]');
      // a finger on the row at time 0: down, `moves`, then up `upAt` ms on; returns the touchend
      const finger = async (moves: [number, number][], upAt: number): Promise<TouchEvent> => {
        const send = (type: string, x: number, y: number, t: number): TouchEvent => {
          const touch = new Touch({ identifier: 1, target: row, clientX: x, clientY: y });
          const e = new TouchEvent(type, { bubbles: true, cancelable: true, touches: type === 'touchend' ? [] : [touch], changedTouches: [touch] });
          Object.defineProperty(e, 'timeStamp', { value: t });
          row.dispatchEvent(e);
          return e;
        };
        await fire(() => { send('touchstart', 100, 20, 0); });
        for (const [x, y] of moves) await fire(() => { send('touchmove', x, y, 50); });
        await fire(() => { vi.advanceTimersByTime(upAt); });
        let end!: TouchEvent;
        await fire(() => { end = send('touchend', moves.at(-1)?.[0] ?? 100, moves.at(-1)?.[1] ?? 20, upAt); });
        return end;
      };
      // across: nothing (no swipes on an agent's row), no sheet even held long after
      const across = await finger([[160, 22]], 700);
      assert.deepEqual([across.defaultPrevented, !!sheet(), row.style.transform], [false, false, '']);
      const end = await finger([], 600);
      assert.ok(end.defaultPrevented, "its lift's click cancelled: the sheet under the finger would take it");
      assert.ok(c.querySelector('.agent-row[data-pane-id="p3"]') === row, 'the pressed row, not drawn anew');
      assert.ok(!c.querySelector('[data-agent-more="p3"]'), 'not its menu');
      assert.deepEqual([...sheet()!.querySelectorAll<HTMLElement>('[data-action]')].map((b) => b.dataset.action), ['show', 'ask', 'stop', 'sheet-cancel'],
        "its menu's (a phone's: Open, no Open in herdr), then Cancel");
      assert.equal(sheet()!.textContent!.split('Open')[0], 'w-review · done');
      await fire(() => sheet()!.querySelector<HTMLElement>('[data-action="show"]')!.click());
      assert.deepEqual([location.hash, !!sheet()], ['#/pane/p3', false], 'its first tap: Open');
    } finally {
      vi.useRealTimers();
    }
  });

  it("its menu's Ask quotes the agent (name, purpose, pane, status) in the running Desk's composer; off while its question is open; none on a stopped Desk", async () => {
    const s = fresh();
    await show('personal', s);
    await fire(() => c.querySelector<HTMLElement>('[data-agent-menu="p3"]')!.click());
    await fire(() => c.querySelector<HTMLElement>('[data-agent-more="p3"] [data-action="ask"]')!.click());
    assert.equal(getQuote(draftKey('', 'personal')), agentQuote({ name: 'w-review', purpose: 'レビューの指摘を直す', paneId: 'p3', status: 'done' }));
    assert.equal(location.hash, '#/desk/personal', 'the Desk stays');
    assert.deepEqual(posts, [], 'nothing sent: the user writes the question');
    await unmount!();
    s.orchestrators[0].headless = { pending: { id: 'q', questions: [] } } as unknown as OrchestratorView['headless'];
    await show('personal', s);
    await fire(() => c.querySelector<HTMLElement>('[data-agent-menu="p3"]')!.click());
    const ask = c.querySelector<HTMLButtonElement>('[data-agent-more="p3"] [data-action="ask"]')!;
    assert.deepEqual([ask.disabled, ask.textContent], [true, 'Ask the orchestratorAnswer its question first']);
    await unmount!();
    const items = async (): Promise<string[]> => {
      await fire(() => c.querySelector<HTMLElement>('[data-agent-menu="p3"]')!.click());
      return [...c.querySelectorAll('[data-agent-more="p3"] [role="menuitem"]')].map((e) => e.textContent!);
    };
    const stopped = fresh();
    stopped.orchestrators[1].agents = ['p3'];
    await show('work', stopped);
    assert.deepEqual(await items(), ['Open in herdr', 'Show here', 'Stop agent…'], 'stopped: no composer');
  });

  it("its menu's Stop agent… asks first; Cancel sends nothing, Stop closes the pane", async () => {
    const modals = await render(<Modals />);
    try {
      await show('personal', fresh());
      const stop = async (): Promise<void> => {
        await fire(() => c.querySelector<HTMLElement>('[data-agent-menu="p3"]')!.click());
        await fire(() => c.querySelector<HTMLElement>('[data-agent-more="p3"] [data-action="stop"]')!.click());
        await settle();
      };
      await stop();
      assert.equal(document.querySelector('.mantine-Modal-body > p')!.textContent, 'Stop agent?');
      await fire(() => document.querySelector<HTMLElement>('#cf-cancel')!.click());
      await settle();
      assert.deepEqual(deletes, []);
      await stop();
      await fire(() => document.querySelector<HTMLElement>('#cf-ok')!.click());
      await settle();
      assert.deepEqual(deletes, ['/api/panes/p3']);
      assert.deepEqual(getToasts().map((t) => t.title), ['Stopped']);
      assert.equal(location.hash, '#/desk/personal');
    } finally {
      await modals.unmount();
    }
  });

  it("a row's dim line ends with its agent's kind (its model, when known), as a card's, and nothing else, a linked worktree's too", async () => {
    const s = fresh();
    s.orchestrators[1].agents = s.workspaces.flatMap((w) => w.tabs.flatMap((t) => t.panes.filter((x) => x.agent).map((x) => x.paneId)));
    await show('work', s); // every agent: its account's
    const want = s.workspaces.flatMap((w) => w.tabs.flatMap((t) => t.panes.filter((x) => x.agent)
      .map((x) => [x.paneId, s.models[x.paneId] ? modelLabel(s.models[x.paneId]!) : x.agent!.name].join(' ')))).sort();
    const got = [...c.querySelectorAll<HTMLElement>('.agent-row')].map((r) =>
      [r.dataset.paneId, ...[...r.querySelectorAll('.mantine-Badge-root')].map((b) => b.textContent).filter((t) => !/^(working|done|idle|blocked|unknown)$/i.test(t!))].join(' ')).sort();
    assert.deepEqual(got, want);
    assert.ok(s.workspaces.some((w) => w.worktree?.isLinkedWorktree), 'the recorded State has a linked worktree');
  });
});
