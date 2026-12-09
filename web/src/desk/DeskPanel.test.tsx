// @vitest-environment happy-dom
// desk/DeskPanel.tsx, the Desk on show's column: its name, Needs you, its other agents by urgency, Other; and an agent's
// row there (desk/AgentRow.tsx): its menu, its actions on hover, its long press and swipe, its Stop. The recorded State:
// personal (p4, running; its account p1 p3 p4) and work (stopped, its account unknown: every agent); agents p1 (working)
// p7 (unknown) p6 (blocked) p3 (done, herdr's name w-review).
import { afterEach, beforeEach, describe, it, vi } from 'vitest';
import assert from 'node:assert/strict';
import { act } from 'react';
import { modelLabel } from '../shared/dashboard-group.ts';
import { draftKey, getQuote, setQuote } from '../shared/drafts.ts';
import { clearToasts, getToasts } from '../shared/notify.ts';
import { setAppState, setDeskChat, store } from '../shared/store.ts';
import { WIDE_QUERY } from '../theme.ts';
import { agentQuote, conversationItems, quoteLine, todoQuote } from '../transcript.ts';
import type { AppState, OrchestratorView, TodoItem } from '../types.ts';
import { DeskPanel } from './DeskPanel.tsx';
import { state as recorded } from '../../test/contract.gen.ts';
import { fakeMedia, fire, render } from '../../test/render.ts';

const fresh = (): AppState => structuredClone(recorded);
const settle = (): Promise<void> => act(async () => { await new Promise((r) => setTimeout(r, 20)); });
const item = (id: string, text: string, due: number | null = null): TodoItem => ({ id, text, agent: null, url: null, due, createdAt: Date.now() - 60_000, note: null, source: null });
/** `s` with personal's question open */
const asking = (s: AppState): AppState => {
  s.orchestrators[0].headless = { pending: { id: 'q', questions: [] } } as unknown as OrchestratorView['headless'];
  return s;
};
const P3_QUOTE = agentQuote({ name: 'w-review', purpose: 'レビューの指摘を直す', paneId: 'p3', status: 'done' });
const quote = (): string => getQuote(draftKey('', 'personal'));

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
const row = (id: string): HTMLElement => c.querySelector<HTMLElement>(`.agent-row[data-pane-id="${id}"]`)!;
const menu = (id = 'p3'): HTMLElement | null => c.querySelector<HTMLElement>(`[data-agent-more="${id}"]`);
const menuItems = (id = 'p3'): string[] => [...menu(id)!.querySelectorAll('[role="menuitem"]')].map((e) => e.textContent!);
const openMenu = (id = 'p3'): Promise<void> => fire(() => c.querySelector<HTMLElement>(`[data-agent-menu="${id}"]`)!.click());
const choose = (action: string, id = 'p3'): Promise<void> => fire(() => menu(id)!.querySelector<HTMLElement>(`[data-action="${action}"]`)!.click());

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
  it("has the Desk's name at its top and in its label", async () => {
    await show('personal', fresh());
    assert.equal(c.querySelector('#desk-panel-name')!.textContent, 'Personal');
    assert.equal(c.querySelector('aside#desk-panel')!.getAttribute('aria-label'), 'Personal: what needs you, and its agents');
  });

  it('has only Other with no Desk on show', async () => {
    await show(null, fresh());
    assert.ok(!c.querySelector('#desk-panel-name') && !c.querySelector('[data-panel="needs"]') && !c.querySelector('[data-panel="agents"]'));
    assert.equal(c.querySelector('aside#desk-panel')!.getAttribute('aria-label'), 'Agents');
    assert.deepEqual(ids('[data-panel="other"] .agent-row'), ['p6', 'p7']);
  });

  describe('with a blocked agent and items', () => {
    beforeEach(async () => {
      const s = fresh();
      s.workspaces[0].tabs[0].panes[0].agent!.status = 'blocked'; // p1
      s.orchestrators[0].todos = [item('t1', 'Merge the PR'), item('t2', 'Later on', Date.now() + 3_600_000)];
      await show('personal', s);
    });

    it('counts what needs you, its blocked agents and its items due now', () => {
      assert.equal(head('needs'), 'Needs you · 2');
    });

    it('lists its blocked agents under Needs you as rows', () => {
      assert.deepEqual(ids('[data-panel="needs"] .agent-row'), ['p1']);
    });

    it('lists its items due now under Needs you, the one due later under Later', () => {
      assert.deepEqual(ids('[data-panel="needs"] .desk-todo'), ['t1']);
      assert.ok(c.querySelector('[data-panel="needs"] [data-action="todo-later"]'));
    });

    it('lists its other agents by urgency, done then idle, counted after the heading (a zero dimmed), with no link to a list', () => {
      assert.deepEqual(ids('[data-panel="agents"] .agent-row'), ['p3', 'p4']);
      assert.deepEqual([...c.querySelectorAll<HTMLElement>('[data-panel="agents"] > :first-child .status-counts [data-count]')]
        .map((e) => `${e.textContent}${e.classList.contains('opacity-40') ? ' (dimmed)' : ''}`), ['0 working (dimmed)', '1 done', '1 idle']);
      assert.ok(!c.querySelector('aside#desk-panel a'));
    });
  });

  it('says so when nothing waits and there are no agents', async () => {
    const s = fresh();
    s.orchestrators[0].agents = [];
    await show('personal', s);
    assert.equal(c.querySelector('[data-panel="needs"]')!.textContent, 'Needs youNothing waits on you.');
    assert.match(c.querySelector('[data-panel="agents"]')!.textContent!, /^Agents0 working0 done0 idleNo agents\.$/);
  });

  describe('Other', () => {
    it("lists last the agents no Desk's account lists, blocked first", async () => {
      await show('personal', fresh());
      const other = c.querySelector<HTMLElement>('[data-panel="other"]')!;
      assert.ok(other.firstElementChild!.textContent === 'Other' && other === c.querySelector('aside#desk-panel')!.lastElementChild);
      assert.deepEqual(ids('[data-panel="other"] .agent-row'), ['p6', 'p7']);
    });

    it("opens a row's menu at a click, a PC's Open in herdr first, and no Ask (no Desk's orchestrator has it)", async () => {
      await show('personal', fresh());
      await fire(() => c.querySelector<HTMLElement>('[data-panel="other"] .agent-row[data-pane-id="p6"]')!.click());
      assert.deepEqual([...menu('p6')!.querySelectorAll<HTMLElement>('[role="menuitem"]')].map((e) => e.dataset.action), ['herdr', 'show', 'stop']);
    });

    it('orders them by their last status change when none is blocked', async () => {
      const s = fresh();
      s.workspaces[1].tabs[0].panes[1].agent!.status = 'idle'; // p6: after p7, the newer change
      await show('personal', s);
      assert.deepEqual(ids('[data-panel="other"] .agent-row'), ['p7', 'p6']);
    });

    it("isn't there when every agent is a Desk's", async () => {
      const s = fresh();
      s.orchestrators[0].agents!.push('p6', 'p7');
      await show('personal', s);
      assert.ok(!c.querySelector('[data-panel="other"]'));
    });
  });

  describe("its chat's posts waiting on your reply", () => {
    const owner = {};
    let screen: HTMLElement;
    let post: HTMLElement;
    let scrolled = vi.fn();
    const open = (): HTMLElement | null => c.querySelector<HTMLElement>('[data-awaiting] [data-action="awaiting-show"]');
    let ts = 0; // a post of its own per test: a dismissal stays in store.ts's module state
    beforeEach(async () => {
      ts += 2;
      setDeskChat(owner, { desk: 'personal', items: conversationItems([{ kind: 'user', text: 'ship it?', sidechain: false, ts: ts - 1 },
        { kind: 'assistant', text: '<!-- topic deploy: staging waits on your go-ahead -->\nDeploy now?\n\n<!-- suggest\ngo ahead\n-->', sidechain: false, ts }], new Map()) });
      screen = document.body.appendChild(document.createElement('div')); // the post, as the chat on show draws it
      screen.id = 'screen';
      post = screen.appendChild(document.createElement('div')).appendChild(document.createElement('div'));
      post.parentElement!.className = 'chat-log';
      post.dataset.quote = quoteLine('you', 'Deploy now?');
      scrolled = vi.fn();
      Element.prototype.scrollIntoView = scrolled;
      const s = fresh();
      s.orchestrators[0].agents = [];
      await show('personal', s);
    });
    afterEach(() => {
      setDeskChat(owner, null);
      screen.remove();
    });

    it('counts them and lists them by their topic summary', () => {
      assert.equal(head('needs'), 'Needs you · 1');
      assert.equal(open()!.textContent, 'Personal is waiting for your reply: staging waits on your go-ahead');
    });

    it('takes the chat to the post at a tap, marking it', async () => {
      await fire(() => open()!.click());
      await fire(() => new Promise((r) => requestAnimationFrame(r)));
      assert.ok(scrolled.mock.instances[0] === post && post.dataset.flash === '');
    });

    it('drops one at its ×, on this device', async () => {
      await fire(() => c.querySelector<HTMLElement>('[data-action="awaiting-dismiss"]')!.click());
      assert.deepEqual([head('needs'), open()], ['Needs you', null]);
      assert.match(localStorage.getItem('herdr_awaiting_dismissed')!, /Replying to your message: Deploy now\?/);
    });
  });

  describe('a stopped Desk', () => {
    beforeEach(async () => {
      const s = fresh();
      s.orchestrators[1].agents = ['p1', 'p3', 'p6', 'p7'];
      s.orchestrators[1].todos = [item('t3', 'Log in')];
      await show('work', s);
    });

    it("lists its account's agents, blocked under Needs you, the rest working, done, then idle (p7 unknown)", () => {
      assert.deepEqual([ids('[data-panel="needs"] .agent-row'), ids('[data-panel="agents"] .agent-row')], [['p6'], ['p1', 'p3', 'p7']]);
    });

    it('has its items without Ask', async () => {
      await fire(() => c.querySelector<HTMLElement>('.desk-todo')!.click());
      assert.ok(c.querySelector('[data-action="todo-done"]') && !c.querySelector('[data-action="todo-ask"]'));
    });
  });

  it("quotes an item in its running Desk's composer at its Ask, the Desk staying", async () => {
    const s = fresh();
    s.orchestrators[0].todos = [item('t1', 'Merge the PR')];
    await show('personal', s);
    await fire(() => c.querySelector<HTMLElement>('.desk-todo')!.click());
    await fire(() => c.querySelector<HTMLElement>('[data-action="todo-ask"]')!.click());
    assert.deepEqual([quote(), location.hash], [todoQuote(s.orchestrators[0].todos[0]), '#/desk/personal']);
  });

  describe("an agent's row", () => {
    it("is one button, no ⋮ at rest, its ⋯ (a mouse's, on hover or focus) the row's own click", async () => {
      await show('personal', fresh());
      assert.equal(row('p3').getAttribute('role'), 'button');
      assert.ok(!row('p3').querySelector('.row-more'));
      assert.equal(row('p3').querySelector('button[data-action="agent-more"]')!.getAttribute('aria-label'), 'More: open, stop…');
    });

    it('opens its menu at ⋯, Open in herdr, Show here, Ask, then Stop agent… apart, sending nothing', async () => {
      await show('personal', fresh());
      await fire(() => row('p3').querySelector<HTMLElement>('button[data-action="agent-more"]')!.click());
      assert.deepEqual(menuItems(), ['Open in herdr', 'Show here', 'Ask the orchestrator', 'Stop agent…']);
      assert.ok(menu()!.querySelectorAll('.mantine-Menu-divider').length === 1);
      assert.deepEqual(posts, []);
    });

    it.each(['Enter', ' '])('opens its menu at %j, a click on the row closing it', async (key) => {
      await show('personal', fresh());
      await fire(() => row('p3').dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })));
      assert.ok(menu());
      await fire(() => row('p3').click());
      assert.ok(!menu());
    });

    it("focuses it in herdr at its menu's Open in herdr, no drawer", async () => {
      await show('personal', fresh());
      await openMenu();
      await choose('herdr');
      await settle();
      assert.deepEqual([posts, getToasts().map((t) => t.title), location.hash], [['/api/panes/p3/focus'], ['Opened in herdr'], '#/desk/personal']);
    });

    it("opens its drawer at its menu's Show here, sending nothing", async () => {
      await show('personal', fresh());
      await openMenu();
      await choose('show');
      await settle();
      assert.deepEqual([location.hash, posts], ['#/pane/p3', []]);
    });

    it("quotes the agent (name, purpose, pane, status) in the running Desk's composer at its menu's Ask, the Desk staying, nothing sent", async () => {
      await show('personal', fresh());
      await openMenu();
      await choose('ask');
      assert.deepEqual([quote(), location.hash, posts], [P3_QUOTE, '#/desk/personal', []]);
    });

    it("has its menu's Ask off while the Desk's question is open", async () => {
      await show('personal', asking(fresh()));
      await openMenu();
      const ask = menu()!.querySelector<HTMLButtonElement>('[data-action="ask"]')!;
      assert.deepEqual([ask.disabled, ask.textContent], [true, 'Ask the orchestratorAnswer its question first']);
    });

    it('has no Ask on a stopped Desk, with no composer', async () => {
      const s = fresh();
      s.orchestrators[1].agents = ['p3'];
      await show('work', s);
      await openMenu();
      assert.deepEqual(menuItems(), ['Open in herdr', 'Show here', 'Stop agent…']);
    });
  });

  describe("an agent's row's actions with a mouse, in its time's and status's place (shown by CSS)", () => {
    const actions = (id: string): string[] => [...c.querySelectorAll<HTMLElement>(`.agent-row[data-pane-id="${id}"] [data-action^="agent-"]`)].map((b) => b.dataset.action!);
    const btn = (a: string): HTMLButtonElement => row('p3').querySelector<HTMLButtonElement>(`[data-action="${a}"]`)!;

    it.each([
      ["a running Desk's on a PC", true, 'p3', ['agent-ask', 'agent-herdr', 'agent-more']],
      ["Other's: no orchestrator to ask", true, 'p7', ['agent-herdr', 'agent-more']],
      ["at a phone's width: no Open in herdr", false, 'p3', ['agent-ask', 'agent-more']],
    ])('are, %s, %s', async (_, wide, id, want) => {
      fakeMedia(WIDE_QUERY, wide);
      await show('personal', fresh());
      assert.deepEqual(actions(id), want);
    });

    it('quote the agent at Ask, its own click, the quote kept through a State push', async () => {
      await show('personal', fresh());
      await fire(() => btn('agent-ask').click());
      assert.deepEqual([quote(), menu()], [P3_QUOTE, null]);
      await fire(() => setAppState(fresh()));
      assert.equal(quote(), P3_QUOTE);
    });

    it('focus it in herdr at ↗, its own click, not the menu', async () => {
      await show('personal', fresh());
      await fire(() => btn('agent-herdr').click());
      await settle();
      assert.deepEqual([posts, menu()], [['/api/panes/p3/focus'], null]);
    });

    it("have Ask off while the Desk's question is open", async () => {
      await show('personal', asking(fresh()));
      assert.ok(btn('agent-ask').disabled);
    });
  });

  describe("a long press on an agent's row (a touch screen)", () => {
    const sheet = (): HTMLElement | null => c.querySelector<HTMLElement>('[data-agent-sheet="p3"]');
    // a finger on the row at time 0: down, `moves`, then up `upAt` ms on; returns the touchend
    const finger = async (moves: [number, number][], upAt: number): Promise<TouchEvent> => {
      const send = (type: string, x: number, y: number, t: number): TouchEvent => {
        const touch = new Touch({ identifier: 1, target: row('p3'), clientX: x, clientY: y });
        const e = new TouchEvent(type, { bubbles: true, cancelable: true, touches: type === 'touchend' ? [] : [touch], changedTouches: [touch] });
        Object.defineProperty(e, 'timeStamp', { value: t });
        row('p3').dispatchEvent(e);
        return e;
      };
      await fire(() => { send('touchstart', 100, 20, 0); });
      for (const [x, y] of moves) await fire(() => { send('touchmove', x, y, 50); });
      await fire(() => { vi.advanceTimersByTime(upAt); });
      let end!: TouchEvent;
      await fire(() => { end = send('touchend', moves.at(-1)?.[0] ?? 100, moves.at(-1)?.[1] ?? 20, upAt); });
      return end;
    };
    beforeEach(async () => {
      fakeMedia(WIDE_QUERY, false); // a phone's: Open
      vi.useFakeTimers();
      await show('personal', fresh());
    });
    afterEach(() => { vi.useRealTimers(); });

    it("does nothing after a swipe right (an agent's row doesn't go right), held long after", async () => {
      await finger([[160, 22]], 700);
      assert.deepEqual([!!sheet(), row('p3').style.transform, !!menu()], [false, '', false]);
    });

    it("opens its menu's actions (a phone's), then Cancel, in a sheet, the row not drawn anew and its lift no click", async () => {
      const pressed = row('p3');
      const end = await finger([], 600);
      assert.ok(end.defaultPrevented, "its lift's click cancelled: the sheet under the finger would take it");
      assert.ok(row('p3') === pressed && !menu());
      assert.deepEqual([...sheet()!.querySelectorAll<HTMLElement>('[data-action]')].map((b) => b.dataset.action), ['show', 'ask', 'stop', 'sheet-cancel']);
      assert.equal(sheet()!.textContent!.split('Open')[0], 'w-review · done');
    });

    it('takes the first tap in its sheet', async () => {
      await finger([], 600);
      await fire(() => sheet()!.querySelector<HTMLElement>('[data-action="show"]')!.click());
      assert.deepEqual([location.hash, !!sheet()], ['#/pane/p3', false]);
    });
  });

  describe('Stop agent…', () => {
    let s: AppState;
    const confirm = (id = 'p3'): HTMLElement | null => c.querySelector<HTMLElement>(`[data-agent-stop="${id}"]`);
    const stop = async (id = 'p3'): Promise<void> => {
      await openMenu(id);
      await choose('stop', id);
    };
    const press = (action: string, id = 'p3'): Promise<void> => fire(() => confirm(id)!.querySelector<HTMLElement>(`[data-action="${action}"]`)!.click());
    beforeEach(async () => {
      s = fresh();
      await show('personal', s);
    });

    it('turns the row into its confirm, saying what stopping cuts off, the focus on Keep, no dialog', async () => {
      await stop();
      assert.ok(!row('p3') && !document.querySelector('.mantine-Modal-root'));
      assert.equal(confirm()!.textContent, 'Stop w-review?Its turn has ended: its pane closes.StopKeep');
      assert.ok(document.activeElement === confirm()!.querySelector('[data-action="stop-keep"]'));
    });

    it('puts the row back at Keep, focused, nothing sent', async () => {
      await stop();
      await press('stop-keep');
      await settle();
      assert.ok(!confirm() && document.activeElement === row('p3'));
      assert.deepEqual(deletes, []);
    });

    it('puts the row back at Escape, nothing sent', async () => {
      await stop();
      await fire(() => confirm()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
      await settle();
      assert.deepEqual([confirm(), deletes], [null, []]);
    });

    it("says a working one's turn is cut off", async () => {
      await stop('p1');
      assert.equal(confirm('p1')!.querySelector('p:nth-of-type(2)')!.textContent, 'It is working: its turn is cut off and its pane closes.');
    });

    it('sends one DELETE at Stop, its line staying with no buttons until the State drops the pane', async () => {
      await stop('p1');
      await press('stop-confirm', 'p1');
      await settle();
      assert.deepEqual(deletes, ['/api/panes/p1']);
      assert.ok(confirm('p1') && !confirm('p1')!.querySelector('button'));
      await fire(() => setAppState({ ...s, workspaces: s.workspaces.map((w) => ({ ...w, tabs: w.tabs.map((t) => ({ ...t, panes: t.panes.filter((p) => p.paneId !== 'p1') })) })) }));
      assert.ok(!confirm('p1') && !row('p1'));
    });

    it('puts the row back at a failure and says so', async () => {
      vi.stubGlobal('fetch', () => Promise.resolve({ ok: false, status: 500, json: async () => ({ error: { code: 'error', message: 'herdr is gone' } }) }));
      await stop();
      await press('stop-confirm');
      await settle();
      assert.ok(!confirm() && row('p3'));
      assert.deepEqual(getToasts().map((t) => `${t.title}: ${t.body}`), ['Stop failed: herdr is gone']);
    });
  });

  describe("a swipe left on an agent's row (a touch screen)", () => {
    const acts = (id: string): HTMLElement => c.querySelector<HTMLElement>(`[data-agent-acts="${id}"]`)!;
    const left = (): Promise<void> => {
      const send = (type: string, x: number, t: number): void => {
        const touch = new Touch({ identifier: 1, target: row('p3'), clientX: x, clientY: 20 });
        const e = new TouchEvent(type, { bubbles: true, cancelable: true, touches: type === 'touchend' ? [] : [touch], changedTouches: [touch] });
        Object.defineProperty(e, 'timeStamp', { value: t });
        row('p3').dispatchEvent(e);
      };
      return fire(() => { send('touchstart', 250, 0); send('touchmove', 200, 20); send('touchmove', 20, 40); send('touchend', 20, 60); });
    };
    const tap = (action: string): Promise<void> => fire(() => acts('p3').querySelector<HTMLElement>(`[data-action="${action}"]`)!.click());
    beforeEach(async () => {
      fakeMedia(WIDE_QUERY, false);
      // happy-dom lays nothing out: a row 300px wide, what a swipe left uncovers 144px
      vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) {
        return this.dataset.agentActs != null ? 144 : 300;
      });
      await show('personal', fresh());
    });
    afterEach(() => { vi.restoreAllMocks(); });

    it("uncovers a running Desk's Ask and More, as far as its actions", async () => {
      await left();
      assert.deepEqual([row('p3').style.transform, row('p3').parentElement!.dataset.swipe], ['translateX(-144px)', 'left']);
      assert.deepEqual([...acts('p3').querySelectorAll('button')].map((b) => `${b.dataset.action}:${b.textContent}`), ['swipe-ask:Ask', 'swipe-more:More']);
    });

    it('quotes the agent at Ask, putting them away', async () => {
      await left();
      await tap('swipe-ask');
      assert.deepEqual([quote(), row('p3').style.transform], [P3_QUOTE, '']);
    });

    it('opens its sheet at More', async () => {
      await left();
      await tap('swipe-more');
      assert.ok(c.querySelector('[data-agent-sheet="p3"]'));
    });

    it("has More alone on Other's rows, with no orchestrator to ask", () => {
      assert.deepEqual([...acts('p7').querySelectorAll('button')].map((b) => b.dataset.action), ['swipe-more']);
    });
  });

  it("ends a row's dim line with its agent's kind (its model, when known) and nothing else, a linked worktree's too", async () => {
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
