// @vitest-environment happy-dom
// desk/AgentRow.tsx: an agent as the app lists it (AgentRow: a Desk's agents popover, its panel, the PC rail's Other), the
// State such a list draws while a finger is down (useHeldState), a blocked agent's row, the way to its card in the Desk's
// chat (the card: question-card.test.tsx), and the topbar's ⚙.
import { afterEach, beforeEach, describe, it, vi } from 'vitest';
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
    // beside a long branch a location keeps 2em to hover, and one of about 2em is never cut (nor padded to it)
    const fit = (id: string): string[] => [...c.querySelector('.agent-row[data-pane-id="' + id + '"] .card-location')!.classList]
      .filter((k) => /^(shrink|min-w)/.test(k));
    assert.deepEqual(fit('p6'), ['min-w-[2em]', 'shrink-[4]']);
    assert.deepEqual(fit('p1'), ['shrink-0'], '"repo"');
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
  // p6 is blocked in the recorded State, on these (when its transcript or its screen says so)
  const QUESTION: QuestionResponse = { id: 'toolu_1', questions: [
    { question: 'Which branch should the docs go to?', header: 'Base', multiSelect: false, options: [{ label: 'main', description: '' }, { label: 'docs', description: '' }] },
    { question: 'Which sections?', header: 'Sections', multiSelect: true, options: [{ label: 'Fields', description: '' }, { label: 'Errors', description: '' }] }] };
  const ASK = ['─'.repeat(40), ' ☐ Fruit', 'Pick a fruit', '', '❯ 1. apple', '     Crisp and sweet', '  2. banana', '  3. Type something.', '─'.repeat(40),
    '  4. Chat about this', 'Enter to select · ↑/↓ to navigate · Esc to cancel'].join('\n');
  const PERMISSION = ['─'.repeat(40), ' Bash command', ' pnpm test', '╌'.repeat(40), ' Do you want to proceed?', ' ❯ 1. Yes', '   2. Yes, and always allow pnpm test', '   3. No', '',
    ' Esc to cancel · Tab to amend'].join('\n');
  const flush = (): Promise<void> => act(async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); });
  // the transcript's none counts once read again READ_SOON on (questions.ts), then its screen is read
  const soon = (): Promise<void> => act(async () => { await vi.advanceTimersByTimeAsync(READ_SOON); for (let i = 0; i < 20; i++) await Promise.resolve(); });
  const row = (c: HTMLElement, id = 'p6') => c.querySelector<HTMLElement>(`.agent-row[data-pane-id="${id}"]`)!;
  const entry = (c: HTMLElement): string[] | null => {
    const e = row(c).querySelector('[data-row-prompt]');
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

  it('reads only a blocked pane, its transcript first, as it shows and every 10 s while in view: how many questions, their headers, the first, Answer…', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    questions.p6 = QUESTION;
    const c = await show(fresh());
    await flush();
    assert.deepEqual(asked(), ['p6']);
    assert.deepEqual(reads(), [], 'its transcript had it: no screen read');
    assert.deepEqual(entry(c), ['2 questions · Base · Sections', 'Which branch should the docs go to?', 'Answer…']);
    assert.ok(row(c).querySelector('[data-answer]') === null, 'no answer on the row');
    assert.equal(row(c).querySelector('.card-location'), null);
    assert.ok(row(c, 'p7').querySelector('.card-location') && !row(c, 'p7').querySelector('[data-row-prompt]'), 'the others as they are');
    await act(async () => { vi.advanceTimersByTime(QUESTION_EVERY); });
    await flush();
    assert.deepEqual(asked(), ['p6', 'p6']);
    hidden = true;
    await act(async () => { vi.advanceTimersByTime(QUESTION_EVERY); });
    assert.deepEqual(asked(), ['p6', 'p6'], 'none while out of view');
  });

  it("none in its transcript: what its screen shows, a question or a permission; nothing there, the row as it is", async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    screens.p6 = ASK;
    const c = await show(fresh());
    await flush();
    assert.equal(entry(c), null, 'nothing before its transcript has had a second look');
    await soon();
    assert.deepEqual([asked().length, reads()], [2, ['p6']]);
    assert.deepEqual(entry(c), ['A question', 'Pick a fruit', 'Answer…']);
    await fire(() => setAppState(as('working')));
    screens.p6 = PERMISSION;
    await fire(() => setAppState(as('blocked')));
    await soon();
    assert.deepEqual(entry(c), ['Asks for permission', 'Bash command pnpm test\nDo you want to proceed?', 'Answer…'], 'its dashed rules: line breaks');
    await fire(() => setAppState(as('working')));
    screens.p6 = '❯ 1. Yes\n  2. No'; // a menu, but nothing says what it asks
    await fire(() => setAppState(as('blocked')));
    await soon();
    assert.equal(entry(c), null);
    assert.ok(row(c).querySelector('.card-location'));
  });

  it("Answer… takes the user to its card in the Desk's chat (its own click, not the row's menu): the drawer it is in closed first, the card told on the next frame", async () => {
    questions.p6 = QUESTION;
    setAppState(fresh());
    const told: string[] = [];
    const r = await render(<AgentRow card={agentCards(store.appState).find((x) => x.pane.paneId === 'p6')!} close={(focus) => told.push(`close ${focus}`)} />);
    unmounts.push(r.unmount);
    await flush();
    const screen = document.body.appendChild(Object.assign(document.createElement('main'), { id: 'screen' }));
    const card = screen.appendChild(document.createElement('div'));
    card.dataset.questionCard = 'p6';
    card.addEventListener('answer', () => told.push('answer'));
    await fire(() => r.container.querySelector<HTMLElement>('[data-action=answer]')!.click());
    assert.ok(r.container.querySelector('[data-agent-more="p6"]') === null, 'no menu');
    await act(async () => { await new Promise((f) => requestAnimationFrame(f)); });
    assert.deepEqual([told, location.hash], [['close false', 'answer'], '#/desk/personal']);
    // no card on show (an agent of no Desk, a stopped Desk's): its drawer, the drawer of Desks left to that
    card.remove();
    await fire(() => r.container.querySelector<HTMLElement>('[data-action=answer]')!.click());
    assert.deepEqual([told.length, location.hash], [2, '#/pane/p6']);
  });

  it('its menu has no answers: Open, Stop', async () => {
    questions.p6 = QUESTION;
    const c = await show(fresh());
    await flush();
    await fire(() => row(c).click());
    const menu = c.querySelector<HTMLElement>('[data-agent-more="p6"]')!;
    assert.deepEqual([...menu.querySelectorAll('[role="menuitem"]')].map((e) => e.textContent), ['Open', 'Stop agent…Interrupts its turn'], 'a waiting one\'s Stop says it cuts its turn off');
  });

  it('a read that lands while a finger is down shows once it lifts, as the list holds still (a part replaced under it loses the touch)', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    questions.p6 = { ...QUESTION, id: '' }; // none yet: its screen is read meanwhile (nothing on it)
    const c = await show(fresh());
    await flush();
    const touch = (type: string, fingers: number) =>
      fire(() => document.body.dispatchEvent(new TouchEvent(type, { bubbles: true, touches: Array.from({ length: fingers }, () => ({ clientX: 0 }) as Touch) })));
    await touch('touchstart', 1);
    questions.p6 = QUESTION;
    await act(async () => { vi.advanceTimersByTime(QUESTION_EVERY); });
    await flush();
    assert.ok(asked().length >= 2);
    assert.equal(entry(c), null, 'held');
    await touch('touchend', 0);
    await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
    assert.deepEqual(entry(c)?.[0], '2 questions · Base · Sections');
  });

  it('a touch whose element went away under it holds nothing (its touchend never comes)', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    questions.p6 = { ...QUESTION, id: '' };
    const c = await show(fresh());
    await flush();
    const gone = document.body.appendChild(document.createElement('div'));
    await fire(() => gone.dispatchEvent(new TouchEvent('touchstart', { bubbles: true, touches: [{ clientX: 0 } as Touch] })));
    gone.remove(); // drawn away under the finger: its touchend goes to the detached node
    questions.p6 = QUESTION;
    await act(async () => { vi.advanceTimersByTime(QUESTION_EVERY); });
    await flush();
    assert.deepEqual(entry(c)?.[0], '2 questions · Base · Sections');
  });

  it('no read of a pane the State has working, though its row, held under a finger, still draws it blocked', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    questions.p6 = QUESTION;
    const c = await show(fresh());
    await flush();
    const list = c.querySelector('#rows')!;
    const touch = (type: string, fingers: number) =>
      fire(() => list.dispatchEvent(new TouchEvent(type, { bubbles: true, touches: Array.from({ length: fingers }, () => ({ clientX: 0 }) as Touch) })));
    await touch('touchstart', 1);
    try {
      await fire(() => setAppState(as('working')));
      assert.equal(entry(c)?.[1], 'Which branch should the docs go to?', 'the list holds still');
      await act(async () => { vi.advanceTimersByTime(QUESTION_EVERY); });
      assert.deepEqual(asked(), ['p6']);
    } finally {
      await touch('touchend', 0);
    }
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
