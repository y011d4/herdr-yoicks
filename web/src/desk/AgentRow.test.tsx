// @vitest-environment happy-dom
// desk/AgentRow.tsx: an agent's row (its lines, its menu, a blocked one's way to its card in the Desk's chat), the State a
// list of rows draws while a finger is down (useHeldState), and the topbar's ⚙.
import { afterEach, beforeAll, beforeEach, describe, it, vi } from 'vitest';
import assert from 'node:assert/strict';
import { act } from 'react';
import { clearToasts } from '../shared/notify.ts';
import { READ_EVERY as QUESTION_EVERY, READ_SOON } from '../questions/questions.ts';
import { setAppState, store } from '../shared/store.ts';
import { WIDE_QUERY } from '../theme.ts';
import type { AppState, QuestionResponse } from '../types.ts';
import { AgentRow, SettingsButton, agentCards, useHeldState } from './AgentRow.tsx';
import { state as recorded } from '../../test/contract.gen.ts';
import { fakeMedia, fire, render } from '../../test/render.ts';

const fresh = (): AppState => structuredClone(recorded);
/** Runs the (fake) timers due and lets React settle. */
const settle = (): Promise<void> => act(async () => { vi.runAllTimers(); });
const flush = (): Promise<void> => act(async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); });

/** Every agent's row, as a list of them draws it: the held State, keyed by pane. */
function Rows() {
  const [state, hold] = useHeldState();
  return <div id="rows" {...hold}>{agentCards(state).map((c) => <AgentRow key={c.pane.paneId} card={c} />)}</div>;
}

let unmounts: Array<() => Promise<void>>;
async function show(state: AppState | null): Promise<HTMLElement> {
  setAppState(state);
  const r = await render(<Rows />);
  unmounts.push(r.unmount);
  return r.container;
}
const ids = (c: HTMLElement): string[] => [...c.querySelectorAll<HTMLElement>('.agent-row')].map((e) => e.dataset.paneId!);
const row = (c: HTMLElement, id: string): HTMLElement => c.querySelector<HTMLElement>(`.agent-row[data-pane-id="${id}"]`)!;
const menuItems = (c: HTMLElement, id: string): string[] => [...c.querySelectorAll(`[data-agent-more="${id}"] [role="menuitem"]`)].map((e) => e.textContent!);
const fingers = (n: number): Touch[] => Array.from({ length: n }, () => ({ clientX: 0 }) as Touch);
const touch = (el: Element, type: string, n = 0): Promise<void> => fire(() => el.dispatchEvent(new TouchEvent(type, { bubbles: true, touches: fingers(n) })));

// The bridge: a pane's question and its screen for its reads (none: no question, no prompt on it), and every request.
let questions: Record<string, QuestionResponse>;
let screens: Record<string, string>;
let reqs: Array<{ method: string; url: string; body: unknown }>;
const reads = (): string[] => reqs.filter((q) => q.method === 'GET' && q.url.includes('/read?')).map((q) => decodeURIComponent(q.url.split('/')[3]));
const asked = (): string[] => reqs.filter((q) => q.method === 'GET' && q.url.endsWith('/question')).map((q) => decodeURIComponent(q.url.split('/')[3]));

beforeEach(() => {
  unmounts = [];
  questions = {};
  screens = {};
  reqs = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    reqs.push({ method: init.method ?? 'GET', url, body: init.body === undefined ? undefined : JSON.parse(String(init.body)) });
    const pane = decodeURIComponent(url.split('/')[3] ?? '');
    const body = /\/question$/.test(url) ? questions[pane] ?? { id: '' } : /\/read\?/.test(url) ? { ansi: screens[pane] ?? '' } : { ok: true };
    return { ok: true, status: 200, json: async () => body };
  });
  location.hash = '#/desk/personal';
  store.seenDone = {};
  clearToasts();
  localStorage.clear();
  fakeMedia(WIDE_QUERY, false);
});
afterEach(async () => {
  vi.useRealTimers();
  for (const u of unmounts) await u();
  setAppState(null); // its panes gone: their prompts too
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('AgentRow', () => {
  it("opens its menu at a click, a phone's Open and Stop agent… (no Open in herdr), opening nothing yet", async () => {
    const c = await show(fresh());
    await fire(() => row(c, 'p7').click());
    assert.deepEqual(menuItems(c, 'p7'), ['Open', 'Stop agent…']);
    assert.equal(location.hash, '#/desk/personal');
  });

  it("opens the agent's drawer at its menu's Open", async () => {
    const c = await show(fresh());
    await fire(() => row(c, 'p7').click());
    await fire(() => c.querySelector<HTMLElement>('[data-agent-more="p7"] [data-action="show"]')!.click());
    assert.equal(location.hash, '#/pane/p7');
  });

  describe('its lines', () => {
    // p7 started by an orchestrator: its tab labelled by its name, a purpose given
    const named = (): AppState => {
      const s = fresh();
      s.workspaces[0].tabs.find((t) => t.panes.some((p) => p.paneId === 'p7'))!.label = 'fix-auth';
      s.workspaces[0].tabs.flatMap((t) => t.panes).find((p) => p.paneId === 'p7')!.agent!.herdrName = 'fix-auth';
      s.purposes.p7 = 'ログインを直す';
      return s;
    };
    const line = (c: HTMLElement, id: string, sel: string): HTMLElement | null => row(c, id).querySelector<HTMLElement>(sel);

    it.each([['p7', 'fix-auth'], ['p3', 'w-review'], ['p6', 'feat #2'], ['p1', 'one #1']])("names %s by herdr's name, else by its tab: %s", async (id, want) => {
      const c = await show(named());
      assert.equal(line(c, id, '.mantine-NavLink-label .truncate')!.textContent, want);
    });

    it('shows its purpose under its name, all of it on hover', async () => {
      const c = await show(named());
      assert.deepEqual(['p7', 'p3'].map((id) => [line(c, id, '.card-purpose')!.textContent, line(c, id, '.card-purpose')!.title]),
        [['ログインを直す', 'ログインを直す'], ['レビューの指摘を直す', 'レビューの指摘を直す']]);
    });

    it('has no purpose line without a purpose', async () => {
      const s = named();
      s.purposes = {};
      const c = await show(s);
      assert.deepEqual(['p7', 'p3', 'p6', 'p1'].map((id) => line(c, id, '.card-purpose')), [null, null, null, null]);
    });

    it.each([['p3', 'repo-wt-feat › feat #1', undefined], ['p7', 'repo', 'main'], ['p6', 'repo-wt-feat', undefined], ['p1', 'repo', 'main']])(
      "says where %s runs as far as its name doesn't (%s), then its branch (%s; none detached)", async (id, where, branch) => {
        const c = await show(named());
        assert.deepEqual([line(c, id, '.card-location')!.textContent, line(c, id, '.card-branch')?.textContent], [where, branch]);
      });

    it.each([['p3', '/home/u/repo-wt-feat › feat #1', undefined], ['p1', '/home/u/repo', 'main']])(
      'shows on hover the directory %s was launched in, in full, not where it cd-ed (%s), and its branch', async (id, where, branch) => {
        const c = await show(named());
        assert.deepEqual([line(c, id, '.card-location')!.title, line(c, id, '.card-branch')?.title], [where, branch]);
      });

    it('shows on hover its location as it is where herdr gave no directory', async () => {
      const s = fresh();
      const p6 = s.workspaces[1].tabs[0].panes.find((p) => p.paneId === 'p6')!;
      p6.launchCwd = p6.cwd = null;
      const c = await show(s);
      assert.equal(line(c, 'p6', '.card-location')!.title, 'repo-wt-feat');
    });

    // beside a long branch a location keeps 2em to hover, and one of about 2em is never cut (nor padded to it)
    it.each([['p6', ['min-w-[2em]', 'shrink-[4]']], ['p1', ['shrink-0']]])('cuts the location of %s short with %j', async (id, want) => {
      const c = await show(fresh());
      assert.deepEqual([...line(c, id, '.card-location')!.classList].filter((k) => /^(shrink|min-w)/.test(k)), want);
    });

    it("shows its model in place of its kind once known, Claude Code's id on hover", async () => {
      const c = await show(fresh()); // the State's models: p1's alone
      const tag = (id: string): HTMLElement => line(c, id, '.mantine-NavLink-description .mantine-Badge-root')!;
      assert.deepEqual([tag('p1').textContent, tag('p1').title, tag('p4').textContent, tag('p4').title], ['Opus 5.5', 'claude-opus-5-5', 'claude', '']);
    });
  });
});

describe('agentCards', () => {
  it('lists every agent with no orchestrator, each drawn as a row', async () => {
    assert.deepEqual(ids(await show(fresh())).sort(), ['p1', 'p3', 'p4', 'p6', 'p7']);
  });

  it.each([[0, ['p1', 'p3', 'p4']], [1, []]])("lists for orchestrator %i only its account's agents", (i, want) => {
    const s = fresh(); // work's account runs none
    assert.deepEqual(agentCards(s, s.orchestrators[i]).map((c) => c.pane.paneId).sort(), want);
  });
});

describe("A blocked agent's row", () => {
  // p6 is blocked in the recorded State, on these (when its transcript or its screen says so)
  const QUESTION: QuestionResponse = { id: 'toolu_1', questions: [
    { question: 'Which branch should the docs go to?', header: 'Base', multiSelect: false, options: [{ label: 'main', description: '' }, { label: 'docs', description: '' }] },
    { question: 'Which sections?', header: 'Sections', multiSelect: true, options: [{ label: 'Fields', description: '' }, { label: 'Errors', description: '' }] }] };
  const ASK = ['─'.repeat(40), ' ☐ Fruit', 'Pick a fruit', '', '❯ 1. apple', '     Crisp and sweet', '  2. banana', '  3. Type something.', '─'.repeat(40),
    '  4. Chat about this', 'Enter to select · ↑/↓ to navigate · Esc to cancel'].join('\n');
  const PERMISSION = ['─'.repeat(40), ' Bash command', ' pnpm test', '╌'.repeat(40), ' Do you want to proceed?', ' ❯ 1. Yes', '   2. Yes, and always allow pnpm test', '   3. No', '',
    ' Esc to cancel · Tab to amend'].join('\n');
  // the transcript's none counts once read again READ_SOON on (questions.ts), then its screen is read
  const soon = (): Promise<void> => act(async () => { await vi.advanceTimersByTimeAsync(READ_SOON); for (let i = 0; i < 20; i++) await Promise.resolve(); });
  const every = (): Promise<void> => act(async () => { vi.advanceTimersByTime(QUESTION_EVERY); });
  const entry = (c: HTMLElement): string[] | null => {
    const e = row(c, 'p6').querySelector('[data-row-prompt]');
    return e && [...e.querySelectorAll('[data-asks-what], [data-asks-question], button')].map((x) => x.textContent!);
  };
  const as = (status: 'working' | 'blocked'): AppState => {
    const s = fresh();
    s.workspaces.flatMap((w) => w.tabs).flatMap((t) => t.panes).find((p) => p.paneId === 'p6')!.agent!.status = status;
    return s;
  };
  let hidden = false;
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
  afterEach(() => { hidden = false; document.getElementById('screen')?.remove(); });

  describe('with a question in its transcript', () => {
    let c: HTMLElement;
    beforeEach(async () => {
      vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
      questions.p6 = QUESTION;
      c = await show(fresh());
      await flush();
    });

    it('shows in place of its dim line how many questions, their headers and the first, with Answer… and no answer', () => {
      assert.deepEqual(entry(c), ['2 questions · Base · Sections', 'Which branch should the docs go to?', 'Answer…']);
      assert.ok(row(c, 'p6').querySelector('[data-answer]') === null);
      assert.equal(row(c, 'p6').querySelector('.card-location'), null);
    });

    it('leaves the other rows as they are', () => {
      assert.ok(row(c, 'p7').querySelector('.card-location') && !row(c, 'p7').querySelector('[data-row-prompt]'));
    });

    it("reads only the blocked pane's transcript, and no screen", () => {
      assert.deepEqual([asked(), reads()], [['p6'], []]);
    });

    it('reads it again every 10 s while in view, not while hidden', async () => {
      await every();
      await flush();
      assert.deepEqual(asked(), ['p6', 'p6']);
      hidden = true;
      await every();
      assert.deepEqual(asked(), ['p6', 'p6']);
    });

    it('has a menu with no answers, its Stop saying it interrupts the turn', async () => {
      await fire(() => row(c, 'p6').click());
      assert.deepEqual(menuItems(c, 'p6'), ['Open', 'Stop agent…Interrupts its turn']);
    });
  });

  describe('with none in its transcript', () => {
    // earlier tests' second looks (real timers, READ_SOON on) would count p6's none mid-test: let them pass with no State
    beforeAll(() => new Promise((r) => setTimeout(r, READ_SOON)));
    beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }); });
    const shown = async (screen: string): Promise<HTMLElement> => {
      screens.p6 = screen;
      const c = await show(fresh());
      await flush();
      await soon();
      return c;
    };

    it("reads its screen only once its transcript's none had a second look", async () => {
      screens.p6 = ASK;
      const c = await show(fresh());
      await flush();
      assert.equal(entry(c), null);
      await soon();
      assert.deepEqual([asked().length, reads()], [2, ['p6']]);
    });

    it.each([
      ['a question', ASK, ['A question', 'Pick a fruit', 'Answer…']],
      ['a permission, its dashed rules as line breaks', PERMISSION, ['Asks for permission', 'Bash command pnpm test\nDo you want to proceed?', 'Answer…']],
    ])('shows what its screen asks, %s', async (_, screen, want) => {
      assert.deepEqual(entry(await shown(screen)), want);
    });

    it("stays as it is where its screen's menu says not what it asks", async () => {
      const c = await shown('❯ 1. Yes\n  2. No');
      assert.equal(entry(c), null);
      assert.ok(row(c, 'p6').querySelector('.card-location'));
    });

    it('reads its screen afresh at its next wait', async () => {
      const c = await shown(ASK);
      await fire(() => setAppState(as('working')));
      screens.p6 = PERMISSION;
      await fire(() => setAppState(as('blocked')));
      await soon();
      assert.equal(entry(c)![0], 'Asks for permission');
    });
  });

  describe('Answer…', () => {
    let told: string[];
    let rc: HTMLElement;
    let card: HTMLElement;
    beforeEach(async () => {
      questions.p6 = QUESTION;
      setAppState(fresh());
      told = [];
      const r = await render(<AgentRow card={agentCards(store.appState).find((x) => x.pane.paneId === 'p6')!} close={(focus) => told.push(`close ${focus}`)} />);
      unmounts.push(r.unmount);
      rc = r.container;
      await flush();
      const screen = document.body.appendChild(Object.assign(document.createElement('main'), { id: 'screen' }));
      card = screen.appendChild(document.createElement('div'));
      card.dataset.questionCard = 'p6';
      card.addEventListener('answer', () => told.push('answer'));
    });
    const answer = (): Promise<void> => fire(() => rc.querySelector<HTMLElement>('[data-action=answer]')!.click());

    it("closes the drawer it is in first, then tells its card in the Desk's chat on the next frame, not opening the row's menu", async () => {
      await answer();
      assert.ok(rc.querySelector('[data-agent-more="p6"]') === null);
      await act(async () => { await new Promise((f) => requestAnimationFrame(f)); });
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
    beforeEach(() => { vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] }); });

    it('shows a read that lands while a finger is down once it lifts, as the list holds still (a part replaced under it loses the touch)', async () => {
      questions.p6 = { ...QUESTION, id: '' }; // none yet: its screen is read meanwhile (nothing on it)
      const c = await show(fresh());
      await flush();
      await touch(document.body, 'touchstart', 1);
      questions.p6 = QUESTION;
      await every();
      await flush();
      assert.ok(asked().length >= 2);
      assert.equal(entry(c), null, 'held');
      await touch(document.body, 'touchend');
      await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
      assert.deepEqual(entry(c)?.[0], '2 questions · Base · Sections');
    });

    it('holds nothing for a touch whose element went away under it (its touchend never comes)', async () => {
      questions.p6 = { ...QUESTION, id: '' };
      const c = await show(fresh());
      await flush();
      const gone = document.body.appendChild(document.createElement('div'));
      await touch(gone, 'touchstart', 1);
      gone.remove(); // drawn away under the finger: its touchend goes to the detached node
      questions.p6 = QUESTION;
      await every();
      await flush();
      assert.deepEqual(entry(c)?.[0], '2 questions · Base · Sections');
    });

    it('reads no pane the State has working, though its row, held under a finger, still draws it blocked', async () => {
      questions.p6 = QUESTION;
      const c = await show(fresh());
      await flush();
      const list = c.querySelector('#rows')!;
      await touch(list, 'touchstart', 1);
      try {
        await fire(() => setAppState(as('working')));
        assert.equal(entry(c)?.[1], 'Which branch should the docs go to?', 'the list holds still');
        await every();
        assert.deepEqual(asked(), ['p6']);
      } finally {
        await touch(list, 'touchend');
      }
    });
  });
});

describe('A list of rows under state pushes', () => {
  const renamed = (label: string): AppState => { const s = fresh(); s.workspaces[0].tabs[0].label = label; return s; };
  const name = (c: HTMLElement) => row(c, 'p1').querySelector('.mantine-NavLink-label .truncate')!.textContent;

  it('updates in place, each row (keyed by pane) the same node, also when the order changes', async () => {
    const c = await show(fresh());
    const p1 = row(c, 'p1');
    assert.equal(ids(c)[0], 'p1');
    const s = renamed('pushed');
    s.workspaces[0].tabs[0].panes[0].agent!.stateChangeSeq = 1; // now the oldest change: last
    await fire(() => setAppState(s));
    assert.equal(ids(c).at(-1), 'p1');
    assert.ok(row(c, 'p1') === p1, 'the p1 row is the same element');
    assert.equal(name(c), 'pushed #1'); // the tab's 2nd agent is the orchestrator
  });

  describe('a push while a finger is down', () => {
    let c: HTMLElement;
    let list: Element;
    beforeEach(async () => {
      c = await show(fresh());
      list = c.querySelector('#rows')!;
      // Fake, so lift's setTimeout runs only in settle(): `await fire()` (React's act) itself waits a
      // macrotask (setImmediate), which a real setTimeout(0) can beat under load.
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      await touch(list, 'touchstart', 1);
      await fire(() => setAppState(renamed('pushed')));
    });

    it("isn't drawn", () => {
      assert.equal(name(c), 'one #1');
    });

    it("isn't drawn while another finger is still down", async () => {
      await touch(list, 'touchend', 1);
      await settle();
      assert.equal(name(c), 'one #1');
    });

    it('is drawn on the macrotask after the last finger lifts, not at once (a still tap\'s click lands first)', async () => {
      await touch(list, 'touchend');
      assert.equal(name(c), 'one #1');
      await settle();
      assert.equal(name(c), 'pushed #1');
    });

    it("isn't drawn at a new touch before that macrotask", async () => {
      await touch(list, 'touchend');
      await touch(list, 'touchstart', 1);
      await settle();
      assert.equal(name(c), 'one #1');
    });

    it('is drawn after a touchcancel too', async () => {
      await touch(list, 'touchcancel');
      await settle();
      assert.equal(name(c), 'pushed #1');
    });
  });
});

describe('SettingsButton', () => {
  let c: HTMLElement;
  let setWide: (on: boolean) => Promise<void>;
  beforeEach(async () => {
    setWide = fakeMedia(WIDE_QUERY, false);
    const r = await render(<><div id="bar"><SettingsButton /></div><div id="side"><SettingsButton rail /></div></>);
    unmounts.push(r.unmount);
    c = r.container;
  });

  it("is a phone's topbar's ⚙ (no rail there), which opens Settings", async () => {
    const btns = [...c.querySelectorAll<HTMLElement>('#bar button')];
    assert.deepEqual(btns.map((b) => [b.id, b.classList.contains('mantine-ActionIcon-root'), b.getAttribute('aria-label'), b.textContent]),
      [['btn-settings', true, 'Settings', '⚙']]);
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
