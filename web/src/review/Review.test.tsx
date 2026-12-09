// @vitest-environment happy-dom
// review/Review.tsx: an agent's or a to-do PR's diff in crit, where the PC has it (the State's `crit`). Review diff opens it
// in a tab of its own (the tab first, in the tap; then POST /api/crit's one-time link), the State's `critReviews` marks
// what runs (Open review, Stop review: DELETE /api/crit/<id>), and a finished one no one took shows on its Desk.
import { afterEach, beforeEach, describe, it, vi } from 'vitest';
import assert from 'node:assert/strict';
import { act } from 'react';
import { clearToasts, getToasts } from '../shared/notify.ts';
import { setAppState, store } from '../shared/store.ts';
import type { AppState, CritReview, TodoItem } from '../types.ts';
import { AgentRow, agentCards } from '../desk/AgentRow.tsx';
import { DeskStatus } from '../chat/Pane.tsx';
import { canReview, canReviewPR, prUrl, runningReview, undelivered } from './Review.tsx';
import { Todos } from '../todos/Todos.tsx';
import { state as recorded } from '../../test/contract.gen.ts';
import { fakeMedia, fire, render } from '../../test/render.ts';

const PR = 'https://github.com/o/r/pull/12';
const OPEN = '/crit/0123456789abcdef/?code=c0de';
const running = (r: Partial<CritReview>): CritReview => ({ id: '0123456789abcdef', paneId: null, url: null, desk: 'personal', undelivered: null, ...r });
const withCrit = (crit: boolean, reviews: CritReview[] = []): AppState => {
  const s = structuredClone(recorded);
  s.crit = crit;
  s.critReviews = reviews;
  s.orchestrators[0].todos = [
    { id: 't1', text: 'Review the PR', agent: null, url: `${PR}/files`, due: null, createdAt: 1 },
    { id: 't2', text: 'Read the page', agent: null, url: 'https://example.com/x', due: null, createdAt: 2 },
  ] satisfies TodoItem[];
  return s;
};

interface Req { method: string; url: string; body: any; answered: boolean; answer: (status: number, body: unknown) => void }
let reqs: Req[];
async function answer(match: string, body: unknown, status = 200): Promise<void> {
  const r = reqs.find((q) => !q.answered && `${q.method} ${q.url}` === match);
  assert.ok(r, `no open request ${match}`);
  r.answered = true;
  await act(async () => { r.answer(status, body); for (let i = 0; i < 50; i++) await Promise.resolve(); });
}

// the tabs window.open made: the first, opened in the tap, written to while crit starts, then sent to its link
interface Tab { opener: unknown; closed: boolean; document: { title: string; body: { textContent: string } }; location: { replace: (u: string) => void }; close: () => void }
let tabs: Array<{ url: string; tab: Tab | null }>;
let blocked: boolean;
const newTab = (): Tab => ({ opener: window, closed: false, document: { title: '', body: { textContent: '' } }, location: { replace: vi.fn() }, close: vi.fn() });

let container: HTMLElement;
let unmount: () => Promise<void>;
const $ = <T extends HTMLElement = HTMLElement>(sel: string): T | null => container.querySelector<T>(sel);
const items = (menu: HTMLElement | null): string[] =>
  [...(menu?.querySelectorAll('[role="menuitem"]') ?? [])].map((e) => e.querySelector('.mantine-Menu-itemLabel')?.firstChild?.textContent ?? e.textContent ?? '');

async function show(state: AppState): Promise<void> {
  setAppState(state);
  const card = agentCards(state).find((c) => c.pane.paneId === 'p7')!;
  ({ container, unmount } = await render(<><AgentRow card={card} /><Todos o={state.orchestrators[0]} now={10} />
    <DeskStatus name="personal" state={store.appState} /></>));
}

beforeEach(() => {
  reqs = [];
  tabs = [];
  blocked = false;
  unmount = async () => {};
  clearToasts();
  vi.stubGlobal('fetch', (url: string, init: RequestInit = {}) => new Promise((res) => {
    reqs.push({ method: init.method ?? 'GET', url, body: init.body === undefined ? undefined : JSON.parse(String(init.body)), answered: false,
      answer: (status, body) => res({ ok: status < 400, status, json: async () => body }) });
  }));
  vi.stubGlobal('open', (url: string) => {
    const tab = blocked ? null : newTab();
    tabs.push({ url, tab });
    return tab;
  });
  fakeMedia('(min-width: 1024px)', false);
  location.hash = '#/desk/personal';
});
afterEach(async () => {
  await unmount();
  vi.unstubAllGlobals();
});

describe('Review diff', () => {
  it('is there for an agent in a git checkout and a github.com PR, only where the PC has crit', () => {
    const on = withCrit(true);
    assert.equal(canReview(on, 'p7'), true);
    assert.equal(canReview(on, 'p5'), false, 'a workspace git knows nothing of');
    assert.equal(canReview(withCrit(false), 'p7'), false);
    assert.equal(prUrl(`${PR}/files#diff`), PR, 'a page of the PR is the PR');
    assert.equal(canReviewPR(on, PR), true);
    for (const other of [null, 'https://github.com/o/r/issues/12', 'https://github.com/o/r', 'https://example.com/o/r/pull/12'])
      assert.equal(canReviewPR(on, other), false, String(other));
    assert.equal(canReviewPR(withCrit(false), PR), false);
  });

  it('knows the review running for an agent or a PR, and the ones of a Desk no one took', () => {
    const s = withCrit(true, [running({ paneId: 'p7' }), running({ id: 'b', url: PR }), running({ id: 'c', paneId: 'p3', undelivered: 'x' })]);
    assert.equal(runningReview(s, { paneId: 'p7' })?.id, '0123456789abcdef');
    assert.equal(runningReview(s, { desk: 'personal', url: `${PR}/files` })?.id, 'b');
    assert.equal(runningReview(s, { desk: 'work', url: PR }), null, "another Desk's");
    assert.equal(runningReview(s, { paneId: 'p3' }), null, 'one finished is no review running');
    assert.deepEqual(undelivered(s, 'personal').map((r) => r.id), ['c']);
    assert.deepEqual(undelivered(s, 'work'), []);
  });

  it("an agent row's Review diff opens a tab in the tap, then sends it to the review's one-time link", async () => {
    await show(withCrit(true));
    assert.equal($('.agent-row[data-pane-id="p7"] [data-review-open]'), null);
    await fire(() => $('.agent-row[data-pane-id="p7"]')!.click());
    assert.deepEqual(items($('[data-agent-more="p7"]')), ['Open', 'Review diff', 'Stop agent…']);
    await fire(() => $('[data-agent-more="p7"] [data-action="review"]')!.click());
    assert.equal(tabs.length, 1, 'the tab, before the answer');
    const tab = tabs[0].tab!;
    assert.equal(tabs[0].url, '');
    assert.equal(tab.opener, null, 'no way back into the app from it');
    assert.equal(tab.document.body.textContent, 'Starting crit on the PC…');
    const post = reqs.find((q) => q.url === '/api/crit')!;
    assert.deepEqual([post.method, post.body], ['POST', { paneId: 'p7' }]);
    await answer('POST /api/crit', { ok: true, id: '0123456789abcdef', open: OPEN });
    assert.deepEqual((tab.location.replace as ReturnType<typeof vi.fn>).mock.calls, [[OPEN]]);
    assert.equal(tabs.length, 1);
  });

  it('with the pop-up blocked, it opens the link once it has it; failed, it closes the tab and says why', async () => {
    await show(withCrit(true));
    blocked = true;
    await fire(() => $('.agent-row[data-pane-id="p7"]')!.click());
    await fire(() => $('[data-agent-more="p7"] [data-action="review"]')!.click());
    await answer('POST /api/crit', { ok: true, id: '0123456789abcdef', open: OPEN });
    assert.deepEqual(tabs.map((t) => t.url), ['', OPEN]);
    assert.equal(getToasts().at(-1)?.title, 'The review is ready', 'still blocked: where to open it from');

    blocked = false;
    tabs = [];
    await fire(() => $('.agent-row[data-pane-id="p7"]')!.click());
    await fire(() => $('[data-agent-more="p7"] [data-action="review"]')!.click());
    await answer('POST /api/crit', { error: { code: 'not_a_repo', message: "the agent isn't in a git checkout" } }, 400);
    assert.equal((tabs[0].tab!.close as ReturnType<typeof vi.fn>).mock.calls.length, 1);
    assert.equal(getToasts().at(-1)?.body, "the agent isn't in a git checkout");
  });

  it('while a review runs, the row and the PR item say so, and their menus have Open review and Stop review', async () => {
    await show(withCrit(true, [running({ paneId: 'p7' }), running({ id: 'fedcba9876543210', url: PR })]));
    assert.ok($('.agent-row[data-pane-id="p7"] [data-review-open]'), "the row's mark");
    assert.ok($('[data-todo="t1"] [data-review-open]'), "the item's mark");
    assert.equal($('[data-todo="t2"] [data-review-open]'), null);
    await fire(() => $('.agent-row[data-pane-id="p7"]')!.click());
    assert.deepEqual(items($('[data-agent-more="p7"]')), ['Open', 'Open review', 'Stop review', 'Stop agent…']);
    await fire(() => $('[data-agent-more="p7"] [data-action="review-stop"]')!.click());
    assert.ok(reqs.some((q) => `${q.method} ${q.url}` === 'DELETE /api/crit/0123456789abcdef'), 'Stop');
    assert.equal(tabs.length, 0);

    await fire(() => $('[data-todo="t1"]')!.click());
    await fire(() => $('[data-todo-menu="t1"] [data-action="todo-review-open"]')!.click());
    assert.deepEqual(reqs.find((q) => q.method === 'POST' && q.url === '/api/crit')!.body, { desk: 'personal', url: `${PR}/files` });
    assert.equal(tabs.length, 1);
  });

  it('is in no menu where the PC has no crit, nor on an item that is no PR', async () => {
    await show(withCrit(false));
    await fire(() => $('.agent-row[data-pane-id="p7"]')!.click());
    assert.deepEqual(items($('[data-agent-more="p7"]')), ['Open', 'Stop agent…']);
    await fire(() => $('[data-todo="t1"]')!.click());
    assert.equal($('[data-todo-menu="t1"] [data-action="todo-review"]'), null);
    await unmount();
    await show(withCrit(true));
    await fire(() => $('[data-todo="t2"]')!.click());
    assert.equal($('[data-todo-menu="t2"] [data-action="todo-review"]'), null, 'a link that is no PR');
    assert.ok(!reqs.some((q) => q.url === '/api/crit'), 'nothing started');
  });

  it("a finished review no one took shows on its Desk: Show its message, Copy it, Dismiss it", async () => {
    const text = 'My review of the changes in /r in crit (yoicks sent it at Finish Review): 1 comment.\n- a.go:4: why?';
    await show(withCrit(true, [running({ paneId: 'p3', undelivered: text })]));
    const line = $('[data-kind="review"]')!;
    assert.ok(line, 'on its Desk');
    assert.match(line.textContent!, /Your review in crit finished, but no one could take it/);
    assert.equal($('[data-review-text]'), null);
    await fire(() => $('[data-action="review-show"]')!.click());
    assert.equal($('[data-review-text]')!.textContent, text);
    const copied: string[] = [];
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText: async (t: string) => { copied.push(t); } } });
    await fire(async () => { $('[data-action="review-copy"]')!.click(); await Promise.resolve(); });
    assert.deepEqual(copied, [text]);
    await fire(() => $('[data-action="review-dismiss"]')!.click());
    assert.ok(reqs.some((q) => `${q.method} ${q.url}` === 'DELETE /api/crit/0123456789abcdef'), 'Dismiss');
  });
});
