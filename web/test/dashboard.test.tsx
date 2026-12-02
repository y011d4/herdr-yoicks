// @vitest-environment happy-dom
// ui/Dashboard.tsx: an agent as the app lists it (AgentRow: a Desk's agents popover, its panel, the PC rail's Other), the
// State such a list draws while a finger is down (useHeldState), a blocked agent's card (PromptBox: on its row, and in the
// Desk's chat), and the topbar's ⚙.
import { afterEach, beforeEach, describe, it, vi } from 'vitest';
import assert from 'node:assert/strict';
import { act } from 'react';
import { READ_EVERY } from '../src/blocked-prompts.ts';
import { clearToasts, getToasts } from '../src/notify.ts';
import { promptIdentity } from '../src/prompt.ts';
import { setAppState, store } from '../src/store.ts';
import { WIDE_QUERY } from '../src/theme.ts';
import type { TimelineItem } from '../src/transcript.ts';
import type { AppState } from '../src/types.ts';
import { createChatLog } from '../src/ui/ChatLog.tsx';
import { AgentRow, SettingsButton, agentCards, useHeldState } from '../src/ui/Dashboard.tsx';
import { errors, state as recorded } from './contract.gen.ts';
import { fakeMedia, fire, render } from './render.ts';

const fresh = (): AppState => structuredClone(recorded);
/** Runs the (fake) timers due and lets React settle. */
const settle = (): Promise<void> => act(async () => { vi.runAllTimers(); });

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

// The bridge: a pane's screen for its reads (none: no prompt on it), what a POST gets, and every request.
let screens: Record<string, string>;
let postAnswer: { status: number; body: unknown };
let reqs: Array<{ method: string; url: string; body: unknown }>;
const reads = (): string[] => reqs.filter((q) => q.method === 'GET' && q.url.includes('/read?')).map((q) => decodeURIComponent(q.url.split('/')[3]));

beforeEach(() => {
  unmounts = [];
  screens = {};
  postAnswer = { status: 200, body: { ok: true } };
  reqs = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    reqs.push({ method: init.method ?? 'GET', url, body: init.body === undefined ? undefined : JSON.parse(String(init.body)) });
    const read = url.match(/^\/api\/panes\/([^/]+)\/read\?/);
    const [status, body] = read ? [200, { ansi: screens[decodeURIComponent(read[1])] ?? '' }] : [postAnswer.status, postAnswer.body];
    return { ok: status < 400, status, json: async () => body };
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
  it("opens its menu on a click; a phone's: Open (its drawer) and Stop, no Open in herdr", async () => {
    const c = await show(fresh());
    await fire(() => c.querySelector<HTMLElement>('.agent-row[data-pane-id="p7"]')!.click());
    const menu = c.querySelector<HTMLElement>('[data-agent-more="p7"]')!;
    assert.deepEqual([...menu.querySelectorAll('[role="menuitem"]')].map((e) => e.textContent), ['Open', 'Stop agent…']);
    assert.equal(location.hash, '#/desk/personal', 'nothing opened yet');
    await fire(() => menu.querySelector<HTMLElement>('[data-action="show"]')!.click());
    assert.equal(location.hash, '#/pane/p7');
  });

  it("names its agent by herdr's name, else by its tab; under it its purpose; last, the location its name doesn't say and the branch", async () => {
    const s = fresh();
    const tab = s.workspaces[0].tabs.find((t) => t.panes.some((p) => p.paneId === 'p7'))!;
    tab.label = 'fix-auth';
    tab.panes.find((p) => p.paneId === 'p7')!.agent!.herdrName = 'fix-auth'; // agent start's tab is labelled by the name
    s.purposes.p7 = 'ログインを直す';
    const c = await show(s);
    const row = (id: string): Array<string | undefined> => ['.mantine-NavLink-label .truncate', '.card-purpose', '.card-location', '.card-branch']
      .map((sel) => c.querySelector(`.agent-row[data-pane-id="${id}"] ${sel}`)?.textContent ?? undefined);
    assert.deepEqual(row('p3'), ['w-review', 'レビューの指摘を直す', 'repo-wt-feat › feat #1', undefined]); // detached: no branch
    assert.deepEqual(row('p7'), ['fix-auth', 'ログインを直す', 'repo', 'main']);
    assert.equal(c.querySelector<HTMLElement>('.agent-row[data-pane-id="p7"] .card-purpose')!.title, 'ログインを直す', 'all of it on hover');
    const hover = (id: string): Array<string | undefined> => ['.card-location', '.card-branch']
      .map((sel) => c.querySelector<HTMLElement>(`.agent-row[data-pane-id="${id}"] ${sel}`)?.title);
    assert.deepEqual(hover('p3'), ['/home/u/repo-wt-feat › feat #1', undefined], 'the directory in full on hover');
    assert.deepEqual(hover('p1'), ['/home/u/repo', 'main'], 'where it was launched, not where it cd-ed');
    delete s.purposes.p3;
    delete s.purposes.p7;
    await act(async () => setAppState(structuredClone(s)));
    assert.deepEqual(row('p3'), ['w-review', undefined, 'repo-wt-feat › feat #1', undefined]);
    assert.deepEqual(row('p7'), ['fix-auth', undefined, 'repo', 'main']);
    assert.deepEqual(row('p6'), ['feat #2', undefined, 'repo-wt-feat', undefined]); // no name: the tab
    assert.deepEqual(row('p1'), ['one #1', undefined, 'repo', 'main']);
    const p6 = s.workspaces[1].tabs[0].panes.find((p) => p.paneId === 'p6')!;
    p6.launchCwd = p6.cwd = null;
    await act(async () => setAppState(structuredClone(s)));
    assert.equal(c.querySelector<HTMLElement>('.agent-row[data-pane-id="p6"] .card-location')!.title, 'repo-wt-feat', 'no directory: the label');
  });

  it("shows its model in place of its kind once known (Claude Code's id on hover)", async () => {
    const c = await show(fresh()); // the State's models: p1's alone
    const tag = (id: string): HTMLElement => c.querySelector<HTMLElement>(`.agent-row[data-pane-id="${id}"] .mantine-NavLink-description .mantine-Badge-root`)!;
    assert.deepEqual([tag('p1').textContent, tag('p1').title], ['Opus 5.5', 'claude-opus-5-5']);
    assert.deepEqual([tag('p4').textContent, tag('p4').title], ['claude', '']);
  });

  it('lists every agent; for an orchestrator, only its account\'s', async () => {
    assert.deepEqual(ids(await show(fresh())).sort(), ['p1', 'p3', 'p4', 'p6', 'p7']);
    const s = fresh();
    assert.deepEqual(agentCards(s, s.orchestrators[0]).map((c) => c.pane.paneId).sort(), ['p1', 'p3', 'p4']);
    assert.deepEqual(agentCards(s, s.orchestrators[1]).map((c) => c.pane.paneId), []); // work's account runs none
  });
});

describe("A blocked agent's row", () => {
  // p6 is blocked in the recorded State, on this menu (when its screen says so)
  const ASK = ['─'.repeat(40), ' ☐ Fruit', 'Pick a fruit', '', '❯ 1. apple', '     Crisp and sweet', '  2. banana', '  3. cherry', '  4. Type something.',
    'Enter to select · ↑/↓ to navigate · Esc to cancel'].join('\n');
  const flush = (): Promise<void> => act(async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); });
  const tick = (): Promise<void> => act(async () => { vi.advanceTimersByTime(READ_EVERY); for (let i = 0; i < 20; i++) await Promise.resolve(); });
  const row = (c: HTMLElement, id = 'p6') => c.querySelector<HTMLElement>(`.agent-row[data-pane-id="${id}"]`)!;
  const asked = (c: HTMLElement): string | null => row(c).querySelector('[data-row-prompt] > :first-child')?.textContent ?? null;
  const buttons = (c: HTMLElement): string[] => [...row(c).querySelectorAll('[data-answer]')].map((b) => b.textContent!);
  const posts = () => reqs.filter((q) => q.method === 'POST').map((q) => [q.url, q.body]);
  const as = (status: 'working' | 'blocked'): AppState => {
    const s = fresh();
    s.workspaces.flatMap((w) => w.tabs).flatMap((t) => t.panes).find((p) => p.paneId === 'p6')!.agent!.status = status;
    return s;
  };
  let hidden = false;
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
  afterEach(() => { hidden = false; });

  it('reads only a blocked pane, as it shows and every 5 s while in view; its question and first two answers in place of where it runs', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    screens.p6 = ASK;
    const c = await show(fresh());
    await flush();
    assert.deepEqual(reads(), ['p6']);
    assert.equal(asked(c), 'Pick a fruit');
    assert.deepEqual(buttons(c), ['1 apple', '2 banana']);
    assert.equal(row(c).querySelector<HTMLElement>('[data-answer="1"]')!.title, 'Crisp and sweet');
    assert.equal(row(c).querySelector('.card-location'), null);
    assert.ok(row(c, 'p7').querySelector('.card-location') && !row(c, 'p7').querySelector('[data-row-prompt]'), 'the others as they are');
    await tick();
    assert.deepEqual(reads(), ['p6', 'p6']);
    hidden = true;
    await tick();
    assert.deepEqual(reads(), ['p6', 'p6'], 'none while out of view');
  });

  it("a tap answers it: one POST of its digit into that prompt, not the row's menu; the row says so until the State moves it", async () => {
    screens.p6 = ASK;
    const c = await show(fresh());
    await flush();
    await fire(() => row(c).querySelector<HTMLElement>('[data-answer="2"]')!.click());
    await flush();
    assert.deepEqual(posts(), [['/api/panes/p6/input', { press: '2', expect_prompt: promptIdentity(ASK) }]]);
    assert.equal(c.querySelector('[data-agent-more="p6"]'), null, 'no menu');
    assert.equal(row(c).querySelector('[data-answered]')!.textContent, 'You answered banana');
    assert.deepEqual(buttons(c), []);
    await fire(() => setAppState(as('working')));
    assert.equal(asked(c), null);
    assert.ok(row(c).querySelector('.card-location'));
  });

  it('a prompt changed meanwhile (409): read anew, its buttons again, and a toast', async () => {
    screens.p6 = ASK;
    postAnswer = { status: 409, body: errors.find((e) => e.error.code === 'prompt_changed') };
    const c = await show(fresh());
    await flush();
    screens.p6 = ASK.replace('Pick a fruit', 'Pick another fruit');
    await fire(() => row(c).querySelector<HTMLElement>('[data-answer="1"]')!.click());
    await flush();
    assert.deepEqual(getToasts().map((t) => t.title), ['Prompt changed']);
    assert.deepEqual(reads(), ['p6', 'p6']);
    assert.equal(asked(c), 'Pick another fruit');
    assert.deepEqual(buttons(c), ['1 apple', '2 banana']);
  });

  it('its ⋯ opens its menu: first the other answers and Type an answer…, its drawer', async () => {
    screens.p6 = ASK;
    const c = await show(fresh());
    await flush();
    await fire(() => row(c).querySelector<HTMLElement>('[data-action="answer-more"]')!.click());
    const menu = (): HTMLElement => c.querySelector<HTMLElement>('[data-agent-more="p6"]')!;
    assert.deepEqual([...menu().querySelectorAll('[role="menuitem"]')].map((e) => e.textContent), ['3. cherry', 'Type an answer…', 'Open', 'Stop agent…Interrupts its turn'], 'a waiting one\'s Stop says it cuts its turn off');
    await fire(() => menu().querySelector<HTMLElement>('[data-action="type"]')!.click());
    assert.equal(location.hash, '#/pane/p6');
    await fire(() => row(c).querySelector<HTMLElement>('[data-action="answer-more"]')!.click());
    await fire(() => menu().querySelector<HTMLElement>('[data-action="answer-3"]')!.click());
    await flush();
    assert.deepEqual(posts(), [['/api/panes/p6/input', { press: '3', expect_prompt: promptIdentity(ASK) }]]);
    assert.equal(row(c).querySelector('[data-answered]')!.textContent, 'You answered cherry');
  });

  it('a read that lands while a finger is down shows once it lifts, as the list holds still (a part replaced under it loses the touch)', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const c = await show(fresh()); // no menu on its screen yet
    await flush();
    const touch = (type: string, fingers: number) =>
      fire(() => document.body.dispatchEvent(new TouchEvent(type, { bubbles: true, touches: Array.from({ length: fingers }, () => ({ clientX: 0 }) as Touch) })));
    await touch('touchstart', 1);
    screens.p6 = ASK;
    await tick();
    assert.equal(reads().length, 2);
    assert.equal(asked(c), null, 'held');
    await touch('touchend', 0);
    await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
    assert.equal(asked(c), 'Pick a fruit');
  });

  it('no read of a pane the State has working, though its row, held under a finger, still draws it blocked', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    screens.p6 = ASK;
    const c = await show(fresh());
    await flush();
    const list = c.querySelector('#rows')!;
    const touch = (type: string, fingers: number) =>
      fire(() => list.dispatchEvent(new TouchEvent(type, { bubbles: true, touches: Array.from({ length: fingers }, () => ({ clientX: 0 }) as Touch) })));
    await touch('touchstart', 1);
    try {
      await fire(() => setAppState(as('working')));
      assert.equal(asked(c), 'Pick a fruit', 'the list holds still');
      await tick();
      assert.deepEqual(reads(), ['p6']);
    } finally {
      await touch('touchend', 0);
    }
  });

  it('with no question on its screen, the row as it is; once not blocked, no read, and its next wait starts afresh', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    screens.p6 = '❯ 1. Yes\n  2. No'; // a menu, but nothing says what it asks
    const c = await show(fresh());
    await flush();
    assert.equal(row(c).querySelector('[data-row-prompt]'), null);
    assert.ok(row(c).querySelector('.card-location'));
    screens.p6 = ASK;
    await tick();
    assert.equal(asked(c), 'Pick a fruit');
    await fire(() => setAppState(as('working')));
    await tick();
    await tick();
    assert.deepEqual(reads(), ['p6', 'p6'], 'none once it works');
    // blocked again: nothing from before while its screen is read
    let release = (): void => {};
    vi.stubGlobal('fetch', () => new Promise((r) => { release = () => r({ ok: true, status: 200, json: async () => ({ ansi: '' }) }); }));
    try {
      await fire(() => setAppState(as('blocked')));
      assert.equal(row(c).querySelector('[data-row-prompt]'), null);
    } finally {
      release(); // a read left waiting would keep the module's next ones of p6 from going
      await flush();
    }
  });

  // ChatLog.tsx's WorkerAsks: the same card (PromptBox) under the Desk's chat's notice, p6 named w-6 there
  describe("in the Desk's chat, under the worker's notice", () => {
    const line = (text: string): TimelineItem => ({ kind: 'user', text, sidechain: false, ts: null });
    const BLOCKED = line('[yoicks] w-6: working → blocked');
    const named = (status: 'working' | 'blocked'): AppState => {
      const s = as(status);
      s.workspaces.flatMap((w) => w.tabs).flatMap((t) => t.panes).find((p) => p.paneId === 'p6')!.agent!.herdrName = 'w-6';
      return s;
    };
    let logs: Array<() => void>;
    beforeEach(() => {
      logs = [];
      document.body.append(Object.assign(document.createElement('div'), { id: 'modal-root' })); // the chat's own provider portals its menu there (theme.ts)
    });
    afterEach(() => { for (const end of logs) end(); document.getElementById('modal-root')?.remove(); });
    async function chat(items: TimelineItem[], desk = true): Promise<HTMLElement> {
      const el = document.body.appendChild(document.createElement('div'));
      const log = createChatLog(el, { desk });
      logs.push(() => { log.destroy(); el.remove(); });
      await act(async () => log.reset(items));
      await flush();
      return el;
    }
    const card = (el: HTMLElement) => el.querySelector<HTMLElement>('[data-chat-prompt="w-6"]');

    it('under its last notice, which says it turned blocked: its question and first two answers; a tap answers it; gone once the State moves it', async () => {
      screens.p6 = ASK;
      setAppState(named('blocked'));
      const el = await chat([line('[yoicks] w-6: working → done'), line('go on'), BLOCKED, line('[yoicks] w-1: working → done')]);
      assert.deepEqual(reads(), ['p6']);
      assert.ok(card(el)!.previousElementSibling!.textContent === '[yoicks] w-6: working → blocked', 'right under that notice');
      assert.equal(card(el)!.firstElementChild!.textContent, 'Pick a fruit');
      assert.deepEqual([...card(el)!.querySelectorAll('[data-answer]')].map((b) => b.textContent), ['1 apple', '2 banana']);
      await fire(() => card(el)!.querySelector<HTMLElement>('[data-answer="2"]')!.click());
      await flush();
      assert.deepEqual(posts(), [['/api/panes/p6/input', { press: '2', expect_prompt: promptIdentity(ASK) }]]);
      assert.equal(card(el)!.querySelector('[data-answered]')!.textContent, 'You answered banana');
      await fire(() => setAppState(named('working')));
      assert.ok(card(el) === null);
      assert.equal(el.querySelectorAll('.chat-notice').length, 3, 'the notices stay');
    });

    it("none under an earlier wait's notice, one a later notice moved on, in a pane's chat, or with no question on its screen", async () => {
      screens.p6 = ASK;
      setAppState(named('blocked'));
      assert.ok(card(await chat([BLOCKED, line('[yoicks] w-6: working → done')])) === null);
      const twice = await chat([BLOCKED, line('[yoicks] w-6: working → done\n[yoicks] w-6: working → blocked')]);
      assert.equal(twice.querySelectorAll('[data-chat-prompt]').length, 1);
      assert.equal(card(twice)!.previousElementSibling!.textContent, '[yoicks] w-6: working → blocked');
      assert.ok(twice.querySelectorAll('.chat-notice')[2].nextElementSibling === card(twice), 'under the later line of the two');
      assert.ok(card(await chat([BLOCKED], false)) === null);
      screens.p6 = '❯ 1. Yes\n  2. No';
      await fire(() => setAppState(named('working')));
      await fire(() => setAppState(named('blocked'))); // its next wait, read afresh
      assert.ok(card(await chat([BLOCKED])) === null);
    });

    it('its ⋯: the other answers and Type an answer…, its drawer', async () => {
      screens.p6 = ASK;
      setAppState(named('blocked'));
      const el = await chat([BLOCKED]);
      await fire(() => card(el)!.querySelector<HTMLElement>('[data-action="answer-more"]')!.click());
      const menu = document.querySelector<HTMLElement>('[data-chat-more="w-6"]')!;
      assert.deepEqual([...menu.querySelectorAll('[role="menuitem"]')].map((e) => e.textContent), ['3. cherry', 'Type an answer…']);
      await fire(() => menu.querySelector<HTMLElement>('[data-action="type"]')!.click());
      assert.equal(location.hash, '#/pane/p6');
    });

    it("read after the notice was drawn, it tells the chat it grew (a load event, which the chat's pin to its end follows: pane-view.ts)", async () => {
      screens.p6 = ASK;
      setAppState(named('blocked'));
      const el = document.body.appendChild(document.createElement('div'));
      let loads = 0;
      el.addEventListener('load', () => loads++, true);
      const log = createChatLog(el, { desk: true });
      logs.push(() => { log.destroy(); el.remove(); });
      await act(async () => log.reset([BLOCKED]));
      await flush();
      assert.ok(card(el) && loads === 1, 'once, as its read came in (nothing drawn before it)');
    });
  });
});

describe('A list of rows under state pushes', () => {
  const touch = (el: Element, type: string, fingers = 0) =>
    fire(() => el.dispatchEvent(new TouchEvent(type, { bubbles: true, touches: Array.from({ length: fingers }, () => ({ clientX: 0 }) as Touch) })));
  const renamed = (label: string): AppState => { const s = fresh(); s.workspaces[0].tabs[0].label = label; return s; };
  const name = (c: HTMLElement) => c.querySelector('.agent-row[data-pane-id="p1"] .mantine-NavLink-label .truncate')!.textContent;

  it('updates in place: each row (keyed by pane) stays the same node, also when the order changes', async () => {
    const c = await show(fresh());
    const row = c.querySelector('.agent-row[data-pane-id="p1"]');
    assert.equal(ids(c)[0], 'p1');
    const s = renamed('pushed');
    s.workspaces[0].tabs[0].panes[0].agent!.stateChangeSeq = 1; // now the oldest change: last
    await fire(() => setAppState(s));
    assert.equal(ids(c).at(-1), 'p1');
    assert.ok(c.querySelector('.agent-row[data-pane-id="p1"]') === row, 'the p1 row is the same element');
    assert.equal(name(c), 'pushed #1'); // the tab's 2nd agent is the orchestrator
  });

  it('holds while a finger is down; the latest State shows on the macrotask after the last one lifts', async () => {
    const c = await show(fresh());
    const list = c.querySelector('#rows')!;
    // Fake, so lift's setTimeout runs only in settle(): `await fire()` (React's act) itself waits a
    // macrotask (setImmediate), which a real setTimeout(0) can beat under load.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await touch(list, 'touchstart', 1);
    await fire(() => setAppState(renamed('pushed')));
    assert.equal(name(c), 'one #1');
    await touch(list, 'touchend', 1); // another finger is still down
    await settle();
    assert.equal(name(c), 'one #1');
    await touch(list, 'touchend');
    assert.equal(name(c), 'one #1'); // not at once: a still tap's click lands first
    await settle();
    assert.equal(name(c), 'pushed #1');

    // a new touch before that macrotask keeps holding; touchcancel lifts too
    await touch(list, 'touchstart', 1);
    await fire(() => setAppState(renamed('again')));
    await touch(list, 'touchend');
    await touch(list, 'touchstart', 1);
    await settle();
    assert.equal(name(c), 'pushed #1');
    await touch(list, 'touchcancel');
    await settle();
    assert.equal(name(c), 'again #1');
  });
});

describe('SettingsButton', () => {
  it("⚙ in a topbar on a phone (no rail there), the rail's always (a PC's sidebar, a phone's drawer of Desks)", async () => {
    const setWide = fakeMedia(WIDE_QUERY, false);
    const r = await render(<><div id="bar"><SettingsButton /></div><div id="side"><SettingsButton rail /></div></>);
    unmounts.push(r.unmount);
    const c = r.container;
    const btns = [...c.querySelectorAll<HTMLElement>('#bar button')];
    assert.deepEqual(btns.map((b) => [b.id, b.classList.contains('mantine-ActionIcon-root'), b.getAttribute('aria-label'), b.textContent]),
      [['btn-settings', true, 'Settings', '⚙']]);
    assert.ok(c.querySelector('#side #btn-settings'), "a phone's drawer: its rail's");
    await fire(() => btns[0].click());
    assert.equal(location.hash, '#/settings');
    await setWide(true);
    assert.equal(c.querySelector('#bar')!.innerHTML, '');
    assert.ok(c.querySelector('#side #btn-settings'));
  });
});
