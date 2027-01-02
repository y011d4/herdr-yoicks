// @vitest-environment happy-dom
// desk/AgentRow.tsx: an agent's row (its lines, its menu, a blocked one's way to its card in the Desk's chat), the State a
// list of rows draws while a finger is down (useHeldState), and the topbar's ⚙. On test/rows.ts's recorded State.

import assert from 'node:assert/strict';
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, describe, it, vi } from 'vitest';
import { fire } from '../../test/render.ts';
import {
  ASK,
  ASK_SCREEN,
  actionsButton,
  bridge,
  cleanup,
  flush,
  fresh,
  gets,
  look,
  menu,
  mount,
  openMenu,
  openSheet,
  PERMISSION,
  p6,
  paneOf,
  row,
  setup,
  sheet,
  sheetItems,
  touch,
  wait,
} from '../../test/rows.ts';
import { READ_EVERY as QUESTION_EVERY, READ_SOON } from '../questions/questions.ts';
import { setAppState, store } from '../shared/store.ts';
import type { AppState } from '../types.ts';
import { AgentRow, agentCards, SettingsButton, useHeldState } from './AgentRow.tsx';

/** Runs the (fake) timers due and lets React settle. */
const settle = (): Promise<void> =>
  act(async () => {
    vi.runAllTimers();
  });

/** Every agent's row, as a list of them draws it: the held State, keyed by pane. */
function Rows() {
  const [state, hold] = useHeldState();
  return (
    <div id="rows" {...hold}>
      {agentCards(state).map((c) => (
        <AgentRow key={c.pane.paneId} card={c} />
      ))}
    </div>
  );
}
const show = (state: AppState | null): Promise<HTMLElement> => mount(<Rows />, state);
const ids = (): string[] => [...document.querySelectorAll<HTMLElement>('.agent-row')].map((e) => e.dataset.paneId!);

let setWide: (on: boolean) => Promise<void>;
beforeEach(() => {
  setWide = setup(false);
  localStorage.clear();
});
afterEach(cleanup);

describe('AgentRow', () => {
  describe("at a phone's width", () => {
    beforeEach(() => show(fresh()));
    const press = (key: string): Promise<void> =>
      fire(() => row('p7').dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })));
    const opened = () => [location.hash, !!menu('p7'), !!sheet('p7')];

    it.each([
      ['a click', () => fire(() => row('p7').click())],
      ['Enter', () => press('Enter')],
      ['Space', () => press(' ')],
    ])('opens the agent at %s, no menu of it', async (_, act) => {
      await act();
      assert.deepEqual(opened(), ['#/pane/p7', false, false]);
    });

    it('is a button that says nothing of a menu', () =>
      assert.deepEqual(
        ['role', 'aria-haspopup', 'aria-expanded'].map((a) => row('p7').getAttribute(a)),
        ['button', null, null],
      ));

    it('opens its actions (no Open in herdr) at the button after it, which names it, not the agent; closed, the focus is on the row', async () => {
      const b = actionsButton('p7')!;
      assert.deepEqual(
        [b.tagName, b.textContent, b.getAttribute('aria-haspopup')],
        ['BUTTON', 'Actions for 2', 'dialog'],
      );
      b.focus();
      await openSheet('p7');
      assert.deepEqual([sheetItems('p7'), location.hash], [['Open', 'Stop agent…'], '#/desk/personal']);
      await fire(() => sheet('p7')!.querySelector<HTMLElement>('[data-action="sheet-cancel"]')!.click());
      await wait();
      assert.ok(!sheet('p7') && document.activeElement === row('p7'));
      const enter = (repeat: boolean) => () =>
        row('p7').dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, repeat }),
        );
      await fire(enter(true));
      assert.equal(location.hash, '#/desk/personal', 'the Enter that closed it, still held, opens nothing');
      await fire(enter(false));
      assert.equal(location.hash, '#/pane/p7');
    });

    it("opens its actions at a mouse's ⋯ too, not the agent", async () => {
      await fire(() => row('p7').querySelector<HTMLElement>('[data-action="agent-more"]')!.click());
      assert.deepEqual(opened(), ['#/desk/personal', false, true]);
    });
  });

  it("opens its menu at a click at a PC's width, as it was, with no button after it", async () => {
    await show(fresh());
    await setWide(true);
    await openMenu('p7');
    assert.ok(menu('p7') && !sheet('p7') && !actionsButton('p7'));
    assert.deepEqual([row('p7').getAttribute('aria-haspopup'), location.hash], ['menu', '#/desk/personal']);
  });

  describe('its lines', () => {
    // p7 started by an orchestrator: its tab labelled by its name, a purpose given
    const named = (): AppState => {
      const s = fresh();
      s.workspaces[0].tabs.find((t) => t.panes.some((p) => p.paneId === 'p7'))!.label = 'fix-auth';
      paneOf(s, 'p7').agent!.herdrName = 'fix-auth';
      s.purposes.p7 = 'ログインを直す';
      return s;
    };
    beforeEach(() => show(named()));
    const line = (id: string, sel: string): HTMLElement | null => row(id).querySelector<HTMLElement>(sel);

    it.each([
      ['p7', 'fix-auth'],
      ['p3', 'w-review'],
      ['p6', 'feat #2'],
      ['p1', 'one #1'],
    ])("names %s by herdr's name, else by its tab: %s", (id, want) =>
      assert.equal(line(id, '.mantine-NavLink-label .truncate')!.textContent, want),
    );

    it('shows its purpose under its name, all of it on hover', () => {
      assert.deepEqual(
        ['p7', 'p3'].map((id) => [line(id, '.card-purpose')!.textContent, line(id, '.card-purpose')!.title]),
        [
          ['ログインを直す', 'ログインを直す'],
          ['レビューの指摘を直す', 'レビューの指摘を直す'],
        ],
      );
    });

    it('has no purpose line without a purpose', async () => {
      const s = named();
      s.purposes = {};
      await fire(() => setAppState(s));
      assert.deepEqual(
        ['p7', 'p3', 'p6', 'p1'].map((id) => line(id, '.card-purpose')),
        [null, null, null, null],
      );
    });

    it.each([
      ['p3', 'repo-wt-feat › feat #1', undefined],
      ['p7', 'repo', 'main'],
      ['p6', 'repo-wt-feat', undefined],
      ['p1', 'repo', 'main'],
    ])("says where %s runs as far as its name doesn't (%s), then its branch (%s; none detached)", (id, where, branch) =>
      assert.deepEqual(
        [line(id, '.card-location')!.textContent, line(id, '.card-branch')?.textContent],
        [where, branch],
      ),
    );

    it.each([
      ['p3', '/home/u/repo-wt-feat › feat #1', undefined],
      ['p1', '/home/u/repo', 'main'],
    ])(
      'shows on hover the directory %s was launched in, in full, not where it cd-ed (%s), and its branch',
      (id, where, branch) =>
        assert.deepEqual([line(id, '.card-location')!.title, line(id, '.card-branch')?.title], [where, branch]),
    );

    it('shows on hover its location as it is where herdr gave no directory', async () => {
      const s = named();
      const p = paneOf(s, 'p6');
      p.launchCwd = p.cwd = null;
      await fire(() => setAppState(s));
      assert.equal(line('p6', '.card-location')!.title, 'repo-wt-feat');
    });

    // beside a long branch a location keeps 2em to hover, and one of about 2em is never cut (nor padded to it)
    it.each([
      ['p6', ['min-w-[2em]', 'shrink-[4]']],
      ['p1', ['shrink-0']],
    ])('cuts the location of %s short with %j', (id, want) =>
      assert.deepEqual(
        [...line(id, '.card-location')!.classList].filter((k) => /^(shrink|min-w)/.test(k)),
        want,
      ),
    );

    it("shows its model in place of its kind once known, Claude Code's id on hover", () => {
      const tag = (id: string): HTMLElement => line(id, '.mantine-NavLink-description .mantine-Badge-root')!; // the State's models: p1's alone
      assert.deepEqual(
        [tag('p1').textContent, tag('p1').title, tag('p4').textContent, tag('p4').title],
        ['Opus 5.5', 'claude-opus-5-5', 'claude', ''],
      );
    });
  });
});

describe('agentCards', () => {
  it('lists every agent with no orchestrator, each drawn as a row', async () => {
    await show(fresh());
    assert.deepEqual(ids().sort(), ['p1', 'p3', 'p4', 'p6', 'p7']);
  });

  it.each([
    [0, ['p1', 'p3', 'p4']],
    [1, []],
  ])("lists for orchestrator %i only its account's agents", (i, want) => {
    const s = fresh(); // work's account runs none
    assert.deepEqual(
      agentCards(s, s.orchestrators[i])
        .map((c) => c.pane.paneId)
        .sort(),
      want,
    );
  });
});

describe("A blocked agent's row", () => {
  // p6, blocked in the recorded State, on rows.ts's ASK (its transcript's) or a screen, read once its transcript's none counts (`look`)
  const every = (): Promise<void> =>
    act(async () => {
      vi.advanceTimersByTime(QUESTION_EVERY);
    });
  const entry = (): string[] | null => {
    const e = row('p6').querySelector('[data-row-prompt]');
    return e && [...e.querySelectorAll('[data-asks-what], [data-asks-question], button')].map((x) => x.textContent!);
  };
  let hidden = false;
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
  afterEach(() => {
    hidden = false;
    document.getElementById('screen')?.remove();
  });

  describe('with a question in its transcript', () => {
    beforeEach(async () => {
      vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
      bridge.questions.p6 = ASK;
      await show(fresh());
      await flush();
    });

    it('shows in place of its dim line how many questions, their headers and the first, with Answer… and no answer', () => {
      assert.deepEqual(entry(), ['3 questions · Base · Sections · Layout', 'Which branch?', 'Answer…']);
      assert.ok(
        row('p6').querySelector('[data-answer]') === null && row('p6').querySelector('.card-location') === null,
      );
    });
    it('leaves the other rows as they are', () =>
      assert.ok(row('p7').querySelector('.card-location') && !row('p7').querySelector('[data-row-prompt]')));
    it("reads only the blocked pane's transcript, and no screen", () =>
      assert.deepEqual([gets('/question'), gets('/read?')], [['p6'], []]));

    it('reads it again every 10 s while in view, not while hidden', async () => {
      await every();
      await flush();
      assert.deepEqual(gets('/question'), ['p6', 'p6']);
      hidden = true;
      await every();
      assert.deepEqual(gets('/question'), ['p6', 'p6']);
    });

    it('has no answers among its actions, its Stop saying it interrupts the turn', async () => {
      await openSheet('p6');
      assert.deepEqual(sheetItems('p6'), ['Open', 'Stop agent…Interrupts its turn']);
    });

    it('keeps its question through a read that fails', async () => {
      bridge.questions.p6 = null;
      await every();
      await flush();
      assert.deepEqual([gets('/question'), entry()![1]], [['p6', 'p6'], 'Which branch?']);
    });
  });

  it("reads its screen at once where its transcript can't be read", async () => {
    bridge.questions.p6 = null;
    bridge.screens.p6 = ASK_SCREEN;
    await show(fresh());
    await flush();
    assert.deepEqual([gets('/question'), entry()], [['p6'], ['A question', 'Pick a fruit', 'Answer…']]);
  });

  describe('with none in its transcript', () => {
    // earlier tests' second looks (real timers, READ_SOON on) would count p6's none mid-test: let them pass with no State
    beforeAll(() => new Promise((r) => setTimeout(r, READ_SOON)));
    // its screen, set by each test, is read only at the second look
    beforeEach(async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      await show(fresh());
      await flush();
    });

    it("reads its screen only once its transcript's none had a second look", async () => {
      bridge.screens.p6 = ASK_SCREEN;
      assert.equal(entry(), null);
      await look();
      assert.deepEqual([gets('/question'), gets('/read?')], [['p6', 'p6'], ['p6']]);
    });

    it.each([
      ['a question', ASK_SCREEN, ['A question', 'Pick a fruit', 'Answer…']],
      [
        'a permission, its dashed rules as line breaks',
        PERMISSION,
        ['Asks for permission', 'Bash command pnpm test\nDo you want to proceed?', 'Answer…'],
      ],
    ])('shows what its screen asks, %s', async (_, screen, want) => {
      bridge.screens.p6 = screen;
      await look();
      assert.deepEqual(entry(), want);
    });

    it("stays as it is where its screen's menu says not what it asks", async () => {
      bridge.screens.p6 = '❯ 1. Yes\n  2. No';
      await look();
      assert.ok(entry() === null && row('p6').querySelector('.card-location'));
    });

    it('reads its screen afresh at its next wait', async () => {
      bridge.screens.p6 = ASK_SCREEN;
      await look();
      await fire(() => setAppState(p6('working')));
      bridge.screens.p6 = PERMISSION;
      await fire(() => setAppState(p6('blocked')));
      await look();
      assert.equal(entry()![0], 'Asks for permission');
    });
  });

  describe('Answer…', () => {
    let told: string[];
    let card: HTMLElement;
    beforeEach(async () => {
      bridge.questions.p6 = ASK;
      setAppState(fresh());
      told = [];
      await mount(
        <AgentRow
          card={agentCards(store.appState).find((x) => x.pane.paneId === 'p6')!}
          close={(focus) => told.push(`close ${focus}`)}
        />,
      );
      await flush();
      const screen = document.body.appendChild(Object.assign(document.createElement('main'), { id: 'screen' }));
      card = screen.appendChild(document.createElement('div'));
      card.dataset.questionCard = 'p6';
      card.addEventListener('answer', () => told.push('answer'));
    });
    const answer = (): Promise<void> =>
      fire(() => row('p6').querySelector<HTMLElement>('[data-action=answer]')!.click());

    it("closes the drawer it is in first, then tells its card in the Desk's chat on the next frame, not opening the agent", async () => {
      await answer();
      await act(async () => {
        await new Promise((f) => requestAnimationFrame(f));
      });
      assert.deepEqual([told, location.hash], [['close false', 'answer'], '#/desk/personal']);
    });

    // an agent of no Desk, a stopped Desk's: the drawer of Desks left as it is
    it('opens its drawer with no card on show', async () => {
      card.remove();
      await answer();
      assert.deepEqual([told, location.hash], [[], '#/pane/p6']);
    });
  });

  describe('under a finger', () => {
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    });

    it('shows a read that lands while a finger is down once it lifts, as the list holds still (a part replaced under it loses the touch)', async () => {
      bridge.questions.p6 = { ...ASK, id: '' }; // none yet: its screen is read meanwhile (nothing on it)
      await show(fresh());
      await flush();
      await touch(document.body, 'touchstart', 1);
      bridge.questions.p6 = ASK;
      await every();
      await flush();
      assert.ok(gets('/question').length >= 2);
      assert.equal(entry(), null, 'held');
      await touch(document.body, 'touchend');
      await wait(10);
      assert.deepEqual(entry()?.[0], '3 questions · Base · Sections · Layout');
    });

    it('holds nothing for a touch whose element went away under it (its touchend never comes)', async () => {
      bridge.questions.p6 = { ...ASK, id: '' };
      await show(fresh());
      await flush();
      const gone = document.body.appendChild(document.createElement('div'));
      await touch(gone, 'touchstart', 1);
      gone.remove(); // drawn away under the finger: its touchend goes to the detached node
      bridge.questions.p6 = ASK;
      await every();
      await flush();
      assert.deepEqual(entry()?.[0], '3 questions · Base · Sections · Layout');
    });

    it('reads no pane the State has working, though its row, held under a finger, still draws it blocked', async () => {
      bridge.questions.p6 = ASK;
      const list = (await show(fresh())).querySelector('#rows')!;
      await flush();
      await touch(list, 'touchstart', 1);
      try {
        await fire(() => setAppState(p6('working')));
        assert.equal(entry()?.[1], 'Which branch?', 'the list holds still');
        await every();
        assert.deepEqual(gets('/question'), ['p6']);
      } finally {
        await touch(list, 'touchend');
      }
    });
  });
});

describe('A list of rows under state pushes', () => {
  const renamed = (label: string): AppState => {
    const s = fresh();
    s.workspaces[0].tabs[0].label = label;
    return s;
  };
  const name = () => row('p1').querySelector('.mantine-NavLink-label .truncate')!.textContent;

  it('updates in place, each row (keyed by pane) the same node, also when the order changes', async () => {
    await show(fresh());
    const p1 = row('p1');
    assert.equal(ids()[0], 'p1');
    const s = renamed('pushed');
    s.workspaces[0].tabs[0].panes[0].agent!.stateChangeSeq = 1; // now the oldest change: last
    await fire(() => setAppState(s));
    assert.equal(ids().at(-1), 'p1');
    assert.ok(row('p1') === p1, 'the p1 row is the same element');
    assert.equal(name(), 'pushed #1'); // the tab's 2nd agent is the orchestrator
  });

  describe('a push while a finger is down', () => {
    let list: Element;
    beforeEach(async () => {
      list = (await show(fresh())).querySelector('#rows')!;
      // Fake, so lift's setTimeout runs only in settle(): `await fire()` (React's act) itself waits a
      // macrotask (setImmediate), which a real setTimeout(0) can beat under load.
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      await touch(list, 'touchstart', 1);
      await fire(() => setAppState(renamed('pushed')));
    });

    it("isn't drawn", () => assert.equal(name(), 'one #1'));

    it("isn't drawn while another finger is still down", async () => {
      await touch(list, 'touchend', 1);
      await settle();
      assert.equal(name(), 'one #1');
    });

    it("is drawn on the macrotask after the last finger lifts, not at once (a still tap's click lands first)", async () => {
      await touch(list, 'touchend');
      assert.equal(name(), 'one #1');
      await settle();
      assert.equal(name(), 'pushed #1');
    });

    it("isn't drawn at a new touch before that macrotask", async () => {
      await touch(list, 'touchend');
      await touch(list, 'touchstart', 1);
      await settle();
      assert.equal(name(), 'one #1');
    });

    it('is drawn after a touchcancel too', async () => {
      await touch(list, 'touchcancel');
      await settle();
      assert.equal(name(), 'pushed #1');
    });
  });
});

describe('SettingsButton', () => {
  let c: HTMLElement;
  beforeEach(async () => {
    c = await mount(
      <>
        <div id="bar">
          <SettingsButton />
        </div>
        <div id="side">
          <SettingsButton rail />
        </div>
      </>,
    );
  });

  it("is a phone's topbar's ⚙ (no rail there), which opens Settings", async () => {
    const btns = [...c.querySelectorAll<HTMLElement>('#bar button')];
    assert.deepEqual(
      btns.map((b) => [
        b.id,
        b.classList.contains('mantine-ActionIcon-root'),
        b.getAttribute('aria-label'),
        b.textContent,
      ]),
      [['btn-settings', true, 'Settings', '⚙']],
    );
    await fire(() => btns[0].click());
    assert.equal(location.hash, '#/settings');
  });

  it("is the rail's always (a PC's sidebar, a phone's drawer of Desks)", async () => {
    assert.ok(c.querySelector('#side #btn-settings'));
    await setWide(true);
    assert.ok(c.querySelector('#side #btn-settings'));
  });

  it("isn't in a PC's topbar", async () => {
    await setWide(true);
    assert.equal(c.querySelector('#bar')!.innerHTML, '');
  });
});
