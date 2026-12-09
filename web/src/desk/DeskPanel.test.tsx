// @vitest-environment happy-dom
// desk/DeskPanel.tsx, a PC's Desk column (from 1024px, in the sidebar beside the rail): its name, Needs you (its count), the
// orchestrator's question, the blocked agents as rows and the to-do list; then the other agents by urgency; then Other. An agent's row: its menu (Open in
// herdr, Show here, Ask the orchestrator, Stop agent…, which asks on the row), its actions on hover, its long press and swipe (AgentRow.tsx). The recorded State: personal (p4,
// running; its account p1 p3 p4) and work (stopped, its account unknown: every agent); agents p1 (working) p7 (unknown)
// p6 (blocked) p3 (done, herdr's name w-review).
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

  it("lists its chat's posts waiting on your reply, counted: a tap takes the chat to the post, × drops it on this device", async () => {
    const owner = {};
    setDeskChat(owner, { desk: 'personal', items: conversationItems([{ kind: 'user', text: 'ship it?', sidechain: false, ts: 1 },
      { kind: 'assistant', text: '<!-- topic deploy: staging waits on your go-ahead -->\nDeploy now?\n\n<!-- suggest\ngo ahead\n-->', sidechain: false, ts: 2 }], new Map()) });
    const screen = document.body.appendChild(document.createElement('div')); // the post, as the chat on show draws it
    screen.id = 'screen';
    const post = screen.appendChild(document.createElement('div')).appendChild(document.createElement('div'));
    post.parentElement!.className = 'chat-log';
    post.dataset.quote = quoteLine('you', 'Deploy now?');
    const scrolled = vi.fn();
    Element.prototype.scrollIntoView = scrolled;
    try {
      const s = fresh();
      s.orchestrators[0].agents = [];
      await show('personal', s);
      assert.equal(head('needs'), 'Needs you · 1');
      const open = (): HTMLElement | null => c.querySelector<HTMLElement>('[data-awaiting] [data-action="awaiting-show"]');
      assert.equal(open()!.textContent, 'Personal is waiting for your reply: staging waits on your go-ahead');
      await fire(() => open()!.click());
      await fire(() => new Promise((r) => requestAnimationFrame(r)));
      assert.ok(scrolled.mock.instances[0] === post && post.dataset.flash === '', 'the post scrolled to and marked');
      await fire(() => c.querySelector<HTMLElement>('[data-action="awaiting-dismiss"]')!.click());
      assert.equal(head('needs'), 'Needs you');
      assert.equal(open(), null);
      assert.match(localStorage.getItem('herdr_awaiting_dismissed')!, /Replying to your message: Deploy now\?/, 'kept on this device');
    } finally {
      setDeskChat(owner, null);
      screen.remove();
    }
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
    assert.equal(more.getAttribute('aria-label'), 'More: open, stop…');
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

  it("a long press on an agent's row (a touch screen's) opens its menu's actions in a sheet, the row not drawn anew and its lift no click; the first tap in it is taken; right, nothing", async () => {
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
      // right: nothing (an agent's row doesn't go right), no sheet even held long after, no menu
      await finger([[160, 22]], 700);
      assert.deepEqual([!!sheet(), row.style.transform, !!c.querySelector('[data-agent-more="p3"]')], [false, '', false]);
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

  it("with a mouse, hovered or focused, its actions in its time's and status's place: Ask (a running Desk's), Open in herdr (a PC's), ⋯; Ask and ↗ each its own click, not the menu", async () => {
    const s = fresh();
    await show('personal', s);
    const actions = (id: string): string[] => [...c.querySelectorAll<HTMLElement>(`.agent-row[data-pane-id="${id}"] [data-action^="agent-"]`)].map((b) => b.dataset.action!);
    const btn = (id: string, a: string): HTMLButtonElement => c.querySelector<HTMLButtonElement>(`.agent-row[data-pane-id="${id}"] [data-action="${a}"]`)!;
    assert.deepEqual(actions('p3'), ['agent-ask', 'agent-herdr', 'agent-more'], 'drawn, shown by CSS');
    assert.deepEqual(actions('p7'), ['agent-herdr', 'agent-more'], "Other's: no orchestrator to ask");
    await fire(() => btn('p3', 'agent-ask').click());
    assert.equal(getQuote(draftKey('', 'personal')), agentQuote({ name: 'w-review', purpose: 'レビューの指摘を直す', paneId: 'p3', status: 'done' }));
    await fire(() => btn('p3', 'agent-herdr').click());
    await settle();
    assert.deepEqual(posts, ['/api/panes/p3/focus']);
    assert.ok(!c.querySelector('[data-agent-more="p3"]'), 'no menu');
    await unmount!();
    s.orchestrators[0].headless = { pending: { id: 'q', questions: [] } } as unknown as OrchestratorView['headless'];
    await show('personal', s);
    assert.ok(btn('p3', 'agent-ask').disabled, 'off while its question is open');
    await unmount!();
    fakeMedia(WIDE_QUERY, false);
    await show('personal', fresh());
    assert.deepEqual(actions('p3'), ['agent-ask', 'agent-more'], "a phone's width: no Open in herdr");
  });

  it("its menu's Stop agent… turns the row into its confirm, saying what it cuts off; Keep (or Escape) sends nothing, Stop one DELETE; a failure puts the row back", async () => {
    const s = fresh();
    await show('personal', s);
    const confirm = (id = 'p3'): HTMLElement | null => c.querySelector<HTMLElement>(`[data-agent-stop="${id}"]`);
    const stop = async (id = 'p3'): Promise<void> => {
      await fire(() => c.querySelector<HTMLElement>(`[data-agent-menu="${id}"]`)!.click());
      await fire(() => c.querySelector<HTMLElement>(`[data-agent-more="${id}"] [data-action="stop"]`)!.click());
    };
    await stop();
    assert.ok(!c.querySelector('.agent-row[data-pane-id="p3"]') && !document.querySelector('.mantine-Modal-root'), 'in place of the row, no dialog');
    assert.equal(confirm()!.textContent, 'Stop w-review?Its turn has ended: its pane closes.StopKeep');
    assert.ok(document.activeElement === confirm()!.querySelector('[data-action="stop-keep"]'), 'the focus on Keep');
    await fire(() => confirm()!.querySelector<HTMLElement>('[data-action="stop-keep"]')!.click());
    await settle();
    assert.ok(!confirm() && document.activeElement === c.querySelector('.agent-row[data-pane-id="p3"]'), 'the row back, focused');
    await stop();
    await fire(() => confirm()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    assert.ok(!confirm(), 'Escape: Keep');
    await settle();
    assert.deepEqual(deletes, []);
    await stop('p1'); // working
    assert.equal(confirm('p1')!.querySelector('p:nth-of-type(2)')!.textContent, 'It is working: its turn is cut off and its pane closes.');
    await fire(() => confirm('p1')!.querySelector<HTMLElement>('[data-action="stop-confirm"]')!.click());
    await settle();
    assert.deepEqual(deletes, ['/api/panes/p1']);
    assert.ok(confirm('p1') && !confirm('p1')!.querySelector('button'), 'its line stays, no buttons, until the State drops the pane');
    await fire(() => setAppState({ ...s, workspaces: s.workspaces.map((w) => ({ ...w, tabs: w.tabs.map((t) => ({ ...t, panes: t.panes.filter((p) => p.paneId !== 'p1') })) })) }));
    assert.ok(!confirm('p1') && !c.querySelector('.agent-row[data-pane-id="p1"]'), 'gone with it');
    // a failure: the row back, and a toast
    vi.stubGlobal('fetch', () => Promise.resolve({ ok: false, status: 500, json: async () => ({ error: { code: 'error', message: 'herdr is gone' } }) }));
    await stop();
    await fire(() => confirm()!.querySelector<HTMLElement>('[data-action="stop-confirm"]')!.click());
    await settle();
    assert.ok(!confirm() && c.querySelector('.agent-row[data-pane-id="p3"]'));
    assert.deepEqual(getToasts().map((t) => `${t.title}: ${t.body}`), ['Stop failed: herdr is gone']);
  });

  it("a swipe left on an agent's row (a touch screen's) uncovers Ask (a running Desk's) and More (its sheet), a tap on either doing it; Other's, More alone", async () => {
    fakeMedia(WIDE_QUERY, false);
    // happy-dom lays nothing out: a row 300px wide, what a swipe left uncovers 144px
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) {
      return this.dataset.agentActs != null ? 144 : 300;
    });
    try {
      await show('personal', fresh());
      const row = (id: string): HTMLElement => c.querySelector<HTMLElement>(`.agent-row[data-pane-id="${id}"]`)!;
      const acts = (id: string): HTMLElement => c.querySelector<HTMLElement>(`[data-agent-acts="${id}"]`)!;
      const left = async (id: string): Promise<void> => {
        const send = (type: string, x: number, t: number): void => {
          const touch = new Touch({ identifier: 1, target: row(id), clientX: x, clientY: 20 });
          const e = new TouchEvent(type, { bubbles: true, cancelable: true, touches: type === 'touchend' ? [] : [touch], changedTouches: [touch] });
          Object.defineProperty(e, 'timeStamp', { value: t });
          row(id).dispatchEvent(e);
        };
        await fire(() => { send('touchstart', 250, 0); send('touchmove', 200, 20); send('touchmove', 20, 40); send('touchend', 20, 60); });
      };
      await left('p3');
      assert.deepEqual([row('p3').style.transform, row('p3').parentElement!.dataset.swipe], ['translateX(-144px)', 'left'], 'as far as its actions');
      assert.deepEqual([...acts('p3').querySelectorAll('button')].map((b) => `${b.dataset.action}:${b.textContent}`), ['swipe-ask:Ask', 'swipe-more:More']);
      await fire(() => acts('p3').querySelector<HTMLElement>('[data-action="swipe-ask"]')!.click());
      assert.equal(getQuote(draftKey('', 'personal')), agentQuote({ name: 'w-review', purpose: 'レビューの指摘を直す', paneId: 'p3', status: 'done' }));
      assert.equal(row('p3').style.transform, '', 'put away');
      await left('p3');
      await fire(() => acts('p3').querySelector<HTMLElement>('[data-action="swipe-more"]')!.click());
      assert.ok(c.querySelector('[data-agent-sheet="p3"]'), 'its sheet');
      assert.deepEqual([...acts('p7').querySelectorAll('button')].map((b) => b.dataset.action), ['swipe-more'], "Other's: no orchestrator to ask");
    } finally {
      vi.restoreAllMocks();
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
