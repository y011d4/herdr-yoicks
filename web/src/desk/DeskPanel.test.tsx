// @vitest-environment happy-dom
// desk/DeskPanel.tsx, the Desk on show's column: its name, Needs you, its other agents by urgency, Other, the two as tabs in a
// phone's drawer (desk/DeskDrawer.tsx); and an agent's row there (desk/AgentRow.tsx): its menu, its actions on hover, its long press, its Stop. On test/rows.ts's
// recorded State.

import assert from 'node:assert/strict';
import { act } from 'react';
import { afterEach, beforeEach, describe, it, onTestFinished, vi } from 'vitest';
import { fire } from '../../test/render.ts';
import {
  ASK,
  bridge,
  choose,
  cleanup,
  edited,
  fresh,
  gets,
  item,
  menu,
  menuItems,
  mount,
  openMenu,
  row,
  setup,
  unmountAll,
  urls,
  wait,
} from '../../test/rows.ts';
import { modelLabel } from '../shared/dashboard-group.ts';
import { draftKey, getQuote, setQuote } from '../shared/drafts.ts';
import { getToasts } from '../shared/notify.ts';
import { setAppState, setDeskChat } from '../shared/store.ts';
import { conversationItems } from '../transcript/conversation.ts';
import { agentQuote, todoQuote } from '../transcript/quotes.ts';
import type { AppState, OrchestratorView } from '../types.ts';
import { closeDeskDrawer, DeskDrawer, DesksButton, NeedsOpen } from './DeskDrawer.tsx';
import { DeskPanel } from './DeskPanel.tsx';

/** `s` with personal's question open */
const asking = (s: AppState): AppState => {
  s.orchestrators[0].headless = { pending: { id: 'q', questions: [] } } as unknown as OrchestratorView['headless'];
  return s;
};
const P3_QUOTE = agentQuote({ name: 'w-review', purpose: 'レビューの指摘を直す', paneId: 'p3', status: 'done' });
const quote = (): string => getQuote(draftKey('', 'personal'));

let c: HTMLElement;
let setWide: (on: boolean) => Promise<void>;
const show = async (name: string | null, state: AppState): Promise<void> => {
  c = await mount(<DeskPanel name={name} />, state);
};
const $ = (sel: string): HTMLElement | null => c.querySelector<HTMLElement>(sel);
const ids = (sel: string): string[] =>
  [...c.querySelectorAll<HTMLElement>(sel)].map((e) => e.dataset.paneId ?? e.dataset.todo!);
const head = (panel: string): string => $(`[data-panel="${panel}"]`)!.firstElementChild!.textContent!;
/** One finger on the p3 row at (x, y), `t` ms in: the TouchEvent of `type`, dispatched. */
function touchRow(type: string, x: number, y: number, t: number): TouchEvent {
  const touch = new Touch({ identifier: 1, target: row('p3'), clientX: x, clientY: y });
  const e = new TouchEvent(type, {
    bubbles: true,
    cancelable: true,
    touches: type === 'touchend' ? [] : [touch],
    changedTouches: [touch],
  });
  Object.defineProperty(e, 'timeStamp', { value: t });
  row('p3').dispatchEvent(e);
  return e;
}

beforeEach(() => {
  setWide = setup(true);
});
afterEach(async () => {
  await cleanup();
  setQuote(draftKey('', 'personal'), '');
});

describe('DeskPanel', () => {
  it('has only Other with no Desk on show', async () => {
    await show(null, fresh());
    assert.ok(!$('#desk-panel-name') && !$('[data-panel="needs"]') && !$('[data-panel="agents"]'));
    assert.ok(!$('[role="separator"]'), 'nothing over it to share the height with');
    assert.equal($('aside#desk-panel')!.getAttribute('aria-label'), 'Agents');
    assert.deepEqual(ids('[data-panel="other"] .agent-row'), ['p6', 'p7']);
  });

  describe("in a phone's drawer of Desks", () => {
    const p1Blocked = (s: AppState): void => {
      s.workspaces[0].tabs[0].panes[0].agent!.status = 'blocked';
    };
    const twoTodos = (s: AppState): void => {
      s.orchestrators[0].todos = [item('t1', 'Merge the PR'), item('t2', 'Later on', Date.now() + 3_600_000)];
    };
    const putOff = (s: AppState): void => {
      s.orchestrators[0].headless.deferred = [{ id: 'q', questions: [] }];
    };
    const drawer = async (...edits: ((s: AppState) => void)[]): Promise<void> => {
      await setWide(false);
      c = await mount(
        <>
          <DesksButton name="personal" />
          <NeedsOpen name="personal" />
          <DeskDrawer desk="personal" dot={null} />
        </>,
        edited((s) => {
          for (const edit of edits) edit(s);
        }),
      );
    };
    const tap = (sel: string): Promise<void> => fire(() => $(sel)!.click());
    const agents = (): Promise<void> => tap('[role="tab"]:last-child');
    const tabs = (): string[] =>
      [...c.querySelectorAll('[role="tablist"] [role="tab"]')].map(
        (t) => `${t.textContent}${t.getAttribute('aria-selected') === 'true' ? ', on show' : ''}`,
      );
    afterEach(() => fire(() => closeDeskDrawer())); // its registry outlives a test

    it('has the to-do list and the agents as two tabs, each with how many: its own, blocked first, then Other', async () => {
      await drawer(p1Blocked, twoTodos);
      await tap('#btn-desks');
      assert.deepEqual(tabs(), ['To-do 2, on show', 'Agents 5 2 waiting on you']); // p1, and Other's p6
      assert.deepEqual([ids('.desk-todo'), ids('.agent-row')], [['t1'], []]);
      await agents();
      assert.deepEqual(tabs(), ['To-do 2', 'Agents 5 2 waiting on you, on show']);
      assert.deepEqual([ids('.desk-todo'), ids('.agent-row')], [[], ['p1', 'p3', 'p4', 'p6', 'p7']]);
    });

    it.each([
      ['To-do', 'its square', '#btn-desks', [p1Blocked, twoTodos]],
      ['Agents', 'Needs you, one of its agents waiting', '[data-action="needs"]', [p1Blocked, twoTodos]],
      ['To-do', 'Needs you, only items due', '[data-action="needs"]', [twoTodos]],
      ['To-do', 'Needs you, its own question put off', '[data-action="needs"]', [putOff]],
    ])('opens on %s from %s', async (tab, _, from, edits) => {
      await drawer(...edits);
      await tap(from);
      assert.ok(
        tabs()
          .find((t) => t.endsWith(', on show'))!
          .startsWith(tab),
      );
    });

    it('is on To-do again once it has slid out, on the tab it was on until then', async () => {
      await drawer();
      // a tap's finger, at which the drawer keeps its content while closed (shared/SideDrawer.tsx)
      const at = new Touch({ identifier: 1, target: $('#btn-desks')!, clientX: 100, clientY: 20 });
      await fire(() => $('#btn-desks')!.dispatchEvent(new TouchEvent('touchstart', { bubbles: true, touches: [at] })));
      await tap('#btn-desks');
      await agents();
      await fire(() => closeDeskDrawer());
      assert.match(tabs()[1], /, on show$/);
      await wait(250);
      assert.match(tabs()[0], /, on show$/);
    });

    it("scrolls to a tab's top as it is picked", async () => {
      await drawer();
      await tap('#btn-desks');
      $('#desk-panel')!.scrollTop = 40;
      await agents();
      assert.equal($('#desk-panel')!.scrollTop, 0);
    });

    it("says what its orchestrator itself waits for over either tab, and what a tab doesn't have", async () => {
      await drawer(putOff, (s) => {
        s.orchestrators[0].agents = [];
        s.workspaces = [];
      });
      await tap('#btn-desks');
      assert.ok($('[data-put-off]') && $('#desk-panel')!.textContent!.includes('No to-dos.'));
      assert.deepEqual(tabs(), ['To-do 0, on show', 'Agents 0']);
      await agents();
      assert.ok($('[data-put-off]') && $('#desk-panel')!.textContent!.includes('No agents.'));
    });

    it('reads nothing with no Desk under it (an agent opened by its link), Other having a blocked one', async () => {
      bridge.questions.p6 = ASK;
      await setWide(false);
      c = await mount(<DeskDrawer desk={null} dot={null} />);
      await fire(() => {
        const at = new Touch({ identifier: 1, target: document.body, clientX: 100, clientY: 20 });
        document.body.dispatchEvent(new TouchEvent('touchstart', { bubbles: true, touches: [at] })); // draws its content
      });
      await wait();
      assert.ok($('#desk-panel'));
      assert.deepEqual([ids('.agent-row'), gets('/question')], [[], []]);
    });

    it('reads what a blocked agent waits on only as its row shows', async () => {
      bridge.questions.p1 = bridge.questions.p6 = ASK;
      await drawer(p1Blocked);
      await tap('#btn-desks');
      await wait();
      assert.deepEqual(gets('/question'), []);
      await agents();
      await wait();
      assert.deepEqual(gets('/question').sort(), ['p1', 'p6']);
    });
  });

  describe('with a blocked agent and items', () => {
    beforeEach(async () => {
      const s = fresh();
      s.workspaces[0].tabs[0].panes[0].agent!.status = 'blocked'; // p1
      s.orchestrators[0].todos = [item('t1', 'Merge the PR'), item('t2', 'Later on', Date.now() + 3_600_000)];
      await show('personal', s);
    });

    it('counts what needs you, its blocked agents and its items due now', () =>
      assert.equal(head('needs'), 'Needs you2'));
    it('lists its blocked agents under Needs you as rows', () =>
      assert.deepEqual(ids('[data-panel="needs"] .agent-row'), ['p1']));
    it('lists its items due now under Needs you, the one due later under Later', () => {
      assert.deepEqual(ids('[data-panel="needs"] .desk-todo'), ['t1']);
      assert.ok($('[data-panel="needs"] [data-action="todo-later"]'));
    });

    it('lists its other agents by urgency, done then idle, counted after the heading (a zero dimmed), with no link to a list', () => {
      assert.deepEqual(ids('[data-panel="agents"] .agent-row'), ['p3', 'p4']);
      assert.deepEqual(
        [...c.querySelectorAll<HTMLElement>('[data-panel="agents"] > :first-child .status-counts [data-count]')].map(
          (e) => `${e.textContent}${e.classList.contains('opacity-40') ? ' (dimmed)' : ''}`,
        ),
        ['0 working (dimmed)', '1 done', '1 idle'],
      );
      assert.ok(!$('aside#desk-panel a'));
    });
  });

  it("has its items due now the first added first, turned around at the button by To-do and back, those under Later as they were; this browser's next load has the order picked", async () => {
    const KEPT = 'herdr_todos_newest';
    onTestFinished(() => localStorage.removeItem(KEPT));
    const [soon, late] = [Date.now() + 3_600_000, Date.now() + 7_200_000];
    const s = edited((x) => {
      x.orchestrators[0].todos = [item('t1', 'a'), item('t2', 'b', late), item('t3', 'c'), item('t4', 'd', soon)];
      for (const [i, t] of x.orchestrators[0].todos.entries()) t.createdAt = i + 1;
    });
    const load = async (): Promise<void> => {
      await show('personal', s);
      await fire(() => $('[data-action="todo-later"]')!.click());
    };
    const button = (): HTMLElement => $('[data-action="todo-order"]')!;
    const shown = (): string[] => [ids('.desk-todo').join(' '), button().textContent!, button().title];
    const oldest = ['t1 t3 t4 t2', 'Oldest first ⇅', 'Oldest first: switch to newest first'];
    const newest = ['t3 t1 t4 t2', 'Newest first ⇅', 'Newest first: switch to oldest first'];

    await load();
    assert.deepEqual(shown(), oldest);
    await fire(() => button().click());
    assert.deepEqual(shown(), newest);
    assert.equal(button().getAttribute('aria-label'), button().title);
    assert.equal(localStorage.getItem(KEPT), 'true');
    await fire(() => button().click());
    assert.deepEqual(shown(), oldest);
    await unmountAll();
    localStorage.setItem(KEPT, 'true'); // as a load finds it: read from there, not held by the page
    await load();
    assert.deepEqual(shown(), newest);
  });

  it('has the handle between what needs you and the agents (shared/Resize.tsx) on a PC, tabs in the drawer of Desks', async () => {
    await show('personal', fresh());
    const handle = $('[role="separator"]')!;
    assert.deepEqual(
      [handle.previousElementSibling!.id, handle.getAttribute('aria-controls')],
      ['desk-needs', 'desk-needs'],
    );
    assert.ok(handle.nextElementSibling!.querySelector('[data-panel="agents"]'));
    await unmountAll();
    c = await mount(<DeskPanel name="personal" close={() => {}} />, fresh());
    assert.ok($('[role="tablist"]') && !$('[role="separator"]'));
  });

  it('has the to-do heading right in the part that scrolls: style.css keeps it in sight at both its ends', async () => {
    await show(
      'personal',
      edited((s) => {
        s.orchestrators[0].todos = [item('t1', 'Merge the PR')];
      }),
    );
    assert.equal(
      $('#desk-needs > header ~ header + .desk-todos')?.previousElementSibling?.firstElementChild?.textContent,
      'To-do',
    );
  });

  it('says so when nothing waits and there are no agents', async () => {
    await show(
      'personal',
      edited((s) => {
        s.orchestrators[0].agents = [];
      }),
    );
    assert.equal($('[data-panel="needs"]')!.textContent, 'Needs you0Nothing waits on you.');
    assert.match($('[data-panel="agents"]')!.textContent!, /^Agents0 working0 done0 idleNo agents\.$/);
  });

  it("counts no reply of its chat's for its suggestions: they are only buttons", async () => {
    const owner = {};
    setDeskChat(owner, {
      desk: 'personal',
      items: conversationItems(
        [
          { kind: 'user', text: 'ship it?', sidechain: false, ts: 1 },
          {
            kind: 'assistant',
            text: '<!-- topic deploy: staging waits on your go-ahead -->\nDeploy now?\n\n<!-- suggest\ngo ahead\n-->',
            sidechain: false,
            ts: 2,
          },
        ],
        new Map(),
      ),
    });
    try {
      await show(
        'personal',
        edited((s) => {
          s.orchestrators[0].agents = [];
        }),
      );
      assert.equal($('[data-panel="needs"]')!.textContent, 'Needs you0Nothing waits on you.');
    } finally {
      setDeskChat(owner, null);
    }
  });

  describe('a stopped Desk', () => {
    beforeEach(async () => {
      const s = fresh();
      s.orchestrators[1].agents = ['p1', 'p3', 'p6', 'p7'];
      s.orchestrators[1].todos = [item('t3', 'Log in')];
      await show('work', s);
    });

    it("lists its account's agents, blocked under Needs you, the rest working, done, then idle (p7 unknown)", () => {
      assert.deepEqual(
        [ids('[data-panel="needs"] .agent-row'), ids('[data-panel="agents"] .agent-row')],
        [['p6'], ['p1', 'p3', 'p7']],
      );
    });

    it('has its items without Ask', async () => {
      await fire(() => $('.desk-todo')!.click());
      assert.ok($('[data-action="todo-done"]') && !$('[data-action="todo-ask"]'));
    });

    it("has no Ask in its agents' menus, with no composer", async () => {
      await openMenu();
      assert.deepEqual(menuItems(), ['Open in herdr', 'Show here', 'Stop agent…']);
    });
  });

  it("ends a row's dim line with its agent's kind (its model, when known) and nothing else, a linked worktree's too", async () => {
    const s = fresh();
    s.orchestrators[1].agents = s.workspaces.flatMap((w) =>
      w.tabs.flatMap((t) => t.panes.filter((x) => x.agent).map((x) => x.paneId)),
    );
    await show('work', s); // every agent: its account's
    const want = s.workspaces
      .flatMap((w) =>
        w.tabs.flatMap((t) =>
          t.panes
            .filter((x) => x.agent)
            .map((x) => [x.paneId, s.models[x.paneId] ? modelLabel(s.models[x.paneId]!) : x.agent!.name].join(' ')),
        ),
      )
      .sort();
    const got = [...c.querySelectorAll<HTMLElement>('.agent-row')]
      .map((r) =>
        [
          r.dataset.paneId,
          ...[...r.querySelectorAll('.mantine-Badge-root')]
            .map((b) => b.textContent)
            .filter((t) => !/^(working|done|idle|blocked|unknown)$/i.test(t!)),
        ].join(' '),
      )
      .sort();
    assert.deepEqual(got, want);
    assert.ok(
      s.workspaces.some((w) => w.worktree?.isLinkedWorktree),
      'the recorded State has a linked worktree',
    );
  });

  describe('personal on show', () => {
    beforeEach(() => show('personal', fresh()));

    it('has its name at its top and in its label', () => {
      assert.deepEqual(
        [$('#desk-panel-name')!.textContent, $('aside#desk-panel')!.getAttribute('aria-label')],
        ['Personal', 'Personal: what needs you, and its agents'],
      );
    });

    it("quotes an item in its composer at the item's Ask, the Desk staying", async () => {
      const s = fresh();
      s.orchestrators[0].todos = [item('t1', 'Merge the PR')];
      await fire(() => setAppState(s));
      await fire(() => $('.desk-todo')!.click());
      await fire(() => $('[data-action="todo-ask"]')!.click());
      assert.deepEqual([quote(), location.hash], [todoQuote(s.orchestrators[0].todos[0]), '#/desk/personal']);
    });

    describe('Other', () => {
      it("lists last the agents no Desk's account lists, blocked first", () => {
        const other = $('[data-panel="other"]')!;
        assert.ok(
          other.firstElementChild!.textContent === 'Other' &&
            other === $('aside#desk-panel')!.lastElementChild!.lastElementChild,
        );
        assert.deepEqual(ids('[data-panel="other"] .agent-row'), ['p6', 'p7']);
      });

      it("opens a row's menu at a click, a PC's Open in herdr first, and no Ask (no Desk's orchestrator has it)", async () => {
        await openMenu('p6');
        assert.deepEqual(
          [...menu('p6')!.querySelectorAll<HTMLElement>('[role="menuitem"]')].map((e) => e.dataset.action),
          ['herdr', 'show', 'stop'],
        );
      });

      it('orders them by their last status change when none is blocked', async () => {
        await fire(() =>
          setAppState(
            edited((s) => {
              s.workspaces[1].tabs[0].panes[1].agent!.status = 'idle';
            }),
          ),
        ); // p6: after p7, the newer change
        assert.deepEqual(ids('[data-panel="other"] .agent-row'), ['p7', 'p6']);
      });

      it("isn't there when every agent is a Desk's", async () => {
        await fire(() =>
          setAppState(
            edited((s) => {
              s.orchestrators[0].agents!.push('p6', 'p7');
            }),
          ),
        );
        assert.ok(!$('[data-panel="other"]'));
      });
    });

    describe("an agent's row", () => {
      it("is one button, no ⋮ at rest, its ⋯ (a mouse's, on hover or focus) the row's own click", () => {
        assert.deepEqual(
          [
            row('p3').getAttribute('role'),
            row('p3').querySelector('.row-more'),
            row('p3').querySelector('button[data-action="agent-more"]')!.getAttribute('aria-label'),
          ],
          ['button', null, 'More: open, stop…'],
        );
      });

      it('opens its menu at ⋯, Open in herdr, Show here, Ask, then Stop agent… apart, sending nothing', async () => {
        await fire(() => row('p3').querySelector<HTMLElement>('button[data-action="agent-more"]')!.click());
        assert.deepEqual(menuItems(), ['Open in herdr', 'Show here', 'Ask the orchestrator', 'Stop agent…']);
        assert.ok(menu()!.querySelectorAll('.mantine-Menu-divider').length === 1);
        assert.deepEqual(urls('POST'), []);
      });

      it.each(['Enter', ' '])('opens its menu at %j, a click on the row closing it', async (key) => {
        await fire(() => row('p3').dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })));
        assert.ok(menu());
        await fire(() => row('p3').click());
        assert.ok(!menu());
      });

      // what each of its menu's items did: [posts, the hash, the Desk's composer's quote, the toasts]
      it.each([
        [
          'focuses it in herdr at Open in herdr, no drawer',
          'herdr',
          [['/api/panes/p3/focus'], '#/desk/personal', '', ['Opened in herdr']],
        ],
        ['opens its drawer at Show here, sending nothing', 'show', [[], '#/pane/p3', '', []]],
        [
          "quotes the agent (name, purpose, pane, status) in the running Desk's composer at Ask, the Desk staying, nothing sent",
          'ask',
          [[], '#/desk/personal', P3_QUOTE, []],
        ],
      ])('%s', async (_, action, want) => {
        await choose(action);
        await wait();
        assert.deepEqual([urls('POST'), location.hash, quote(), getToasts().map((t) => t.title)], want);
      });

      it("has its menu's Ask off while the Desk's question is open", async () => {
        await fire(() => setAppState(asking(fresh())));
        await openMenu();
        const ask = menu()!.querySelector<HTMLButtonElement>('[data-action="ask"]')!;
        assert.deepEqual([ask.disabled, ask.textContent], [true, 'Ask the orchestratorAnswer its question first']);
      });
    });

    describe("an agent's row's actions with a mouse, in its time's and status's place (shown by CSS)", () => {
      const actions = (id: string): string[] =>
        [...row(id).querySelectorAll<HTMLElement>('[data-action^="agent-"]')].map((b) => b.dataset.action!);
      const btn = (a: string): HTMLButtonElement => row('p3').querySelector<HTMLButtonElement>(`[data-action="${a}"]`)!;

      it.each([
        ["a running Desk's on a PC", true, 'p3', ['agent-ask', 'agent-herdr', 'agent-more']],
        ["Other's: no orchestrator to ask", true, 'p7', ['agent-herdr', 'agent-more']],
        ["at a phone's width: no Open in herdr", false, 'p3', ['agent-ask', 'agent-more']],
      ])('are, %s, %s', async (_, wide, id, want) => {
        await setWide(wide);
        assert.deepEqual(actions(id), want);
      });

      it('quote the agent at Ask, its own click, the quote kept through a State push', async () => {
        await fire(() => btn('agent-ask').click());
        assert.deepEqual([quote(), menu()], [P3_QUOTE, null]);
        await fire(() => setAppState(fresh()));
        assert.equal(quote(), P3_QUOTE);
      });

      it('focus it in herdr at ↗, its own click, not the menu', async () => {
        await fire(() => btn('agent-herdr').click());
        await wait();
        assert.deepEqual([urls('POST'), menu()], [['/api/panes/p3/focus'], null]);
      });

      it("have Ask off while the Desk's question is open", async () => {
        await fire(() => setAppState(asking(fresh())));
        assert.ok(btn('agent-ask').disabled);
      });
    });

    describe("a long press on an agent's row (a touch screen)", () => {
      const sheet = (): HTMLElement | null => $('[data-agent-sheet="p3"]');
      // a finger on the row at time 0: down, `moves`, then up `upAt` ms on; returns the touchend
      const finger = async (moves: [number, number][], upAt: number): Promise<TouchEvent> => {
        await fire(() => {
          touchRow('touchstart', 100, 20, 0);
        });
        for (const [x, y] of moves)
          await fire(() => {
            touchRow('touchmove', x, y, 50);
          });
        await fire(() => {
          vi.advanceTimersByTime(upAt);
        });
        const [x, y] = moves.at(-1) ?? [100, 20];
        let end!: TouchEvent;
        await fire(() => {
          end = touchRow('touchend', x, y, upAt);
        });
        return end;
      };
      beforeEach(async () => {
        await setWide(false); // a phone's: Open
        vi.useFakeTimers();
      });

      it.each([
        ['right', 220],
        ['left', -20],
      ])('does nothing at a swipe %s, held long after', async (_, x) => {
        const drawn = row('p3').outerHTML;
        const end = await finger([[x, 22]], 700);
        assert.deepEqual(
          [end.defaultPrevented, !!sheet(), !!menu(), row('p3').outerHTML === drawn, quote()],
          [false, false, false, true, ''],
        );
      });

      it("opens its menu's actions (a phone's), then Cancel, in a sheet, the row not drawn anew and its lift no click", async () => {
        const pressed = row('p3');
        const end = await finger([], 600);
        assert.ok(end.defaultPrevented, "its lift's click cancelled: the sheet under the finger would take it");
        assert.ok(row('p3') === pressed && !menu());
        assert.deepEqual(
          [...sheet()!.querySelectorAll<HTMLElement>('[data-action]')].map((b) => b.dataset.action),
          ['show', 'ask', 'stop', 'sheet-cancel'],
        );
        assert.equal(sheet()!.textContent!.split('Open')[0], 'w-review · done');
      });

      it('takes the first tap in its sheet', async () => {
        await finger([], 600);
        await fire(() => sheet()!.querySelector<HTMLElement>('[data-action="show"]')!.click());
        assert.deepEqual([location.hash, !!sheet()], ['#/pane/p3', false]);
      });
    });

    describe('Stop agent…', () => {
      const confirm = (id = 'p3'): HTMLElement | null => $(`[data-agent-stop="${id}"]`);
      const press = (action: string, id = 'p3'): Promise<void> =>
        fire(() => confirm(id)!.querySelector<HTMLElement>(`[data-action="${action}"]`)!.click());

      it('turns the row into its confirm, saying what stopping cuts off, the focus on Keep, no dialog', async () => {
        await choose('stop');
        assert.ok(!row('p3') && !document.querySelector('.mantine-Modal-root'));
        assert.equal(confirm()!.textContent, 'Stop w-review?Its turn has ended: its pane closes.StopKeep');
        assert.ok(document.activeElement === confirm()!.querySelector('[data-action="stop-keep"]'));
      });

      it.each([
        ['Keep', () => press('stop-keep')],
        [
          'Escape',
          () => fire(() => confirm()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))),
        ],
      ])('puts the row back at %s, focused, nothing sent', async (_, back) => {
        await choose('stop');
        await back();
        await wait();
        assert.ok(!confirm() && document.activeElement === row('p3'));
        assert.deepEqual(urls('DELETE'), []);
      });

      it("says a working one's turn is cut off", async () => {
        await choose('stop', 'p1');
        assert.equal(
          confirm('p1')!.querySelector('p:nth-of-type(2)')!.textContent,
          'It is working: its turn is cut off and its pane closes.',
        );
      });

      it('sends one DELETE at Stop, its line staying with no buttons until the State drops the pane', async () => {
        await choose('stop', 'p1');
        await press('stop-confirm', 'p1');
        await wait();
        assert.deepEqual(urls('DELETE'), ['/api/panes/p1']);
        assert.ok(confirm('p1') && !confirm('p1')!.querySelector('button'));
        await fire(() =>
          setAppState(
            edited((s) => {
              s.workspaces[0].tabs[0].panes = s.workspaces[0].tabs[0].panes.filter((p) => p.paneId !== 'p1');
            }),
          ),
        );
        assert.ok(!confirm('p1') && !row('p1'));
      });

      it('puts the row back at a failure and says so', async () => {
        bridge.answer = { status: 500, body: { error: { code: 'error', message: 'herdr is gone' } } };
        await choose('stop');
        await press('stop-confirm');
        await wait();
        assert.ok(!confirm() && row('p3'));
        assert.deepEqual(
          getToasts().map((t) => `${t.title}: ${t.body}`),
          ['Stop failed: herdr is gone'],
        );
      });
    });
  });
});
