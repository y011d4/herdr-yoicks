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
const ID = '0123456789abcdef';
const OPEN = `/crit/${ID}/?code=c0de`;
const running = (r: Partial<CritReview>): CritReview => ({ id: ID, paneId: null, url: null, desk: 'personal', undelivered: null, ...r });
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
const sent = (match: string): boolean => reqs.some((q) => `${q.method} ${q.url}` === match);

// the tabs window.open made: the first, opened in the tap, written to while crit starts, then sent to its link
interface Tab { opener: unknown; closed: boolean; document: { title: string; body: { textContent: string } }; location: { replace: (u: string) => void }; close: () => void }
let tabs: Array<{ url: string; tab: Tab | null }>;
let blocked: boolean;
const newTab = (): Tab => ({ opener: window, closed: false, document: { title: '', body: { textContent: '' } }, location: { replace: vi.fn() }, close: vi.fn() });
const calls = (f: unknown) => (f as ReturnType<typeof vi.fn>).mock.calls;

let container: HTMLElement;
let unmount: () => Promise<void>;
const $ = <T extends HTMLElement = HTMLElement>(sel: string): T | null => container.querySelector<T>(sel);
const click = (sel: string) => fire(() => $(sel)!.click());
const items = (menu: HTMLElement | null): string[] =>
  [...(menu?.querySelectorAll('[role="menuitem"]') ?? [])].map((e) => e.querySelector('.mantine-Menu-itemLabel')?.firstChild?.textContent ?? e.textContent ?? '');
const ROW = '.agent-row[data-pane-id="p7"]';
const rowMenu = async (): Promise<string[]> => { await click(ROW); return items($('[data-agent-more="p7"]')); };
async function reviewFromRow(): Promise<void> {
  await click(ROW);
  await click('[data-agent-more="p7"] [data-action="review"]');
}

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

describe('which reviews there are', () => {
  it('canReview takes an agent in a git checkout, only where the PC has crit', () => {
    assert.equal(canReview(withCrit(true), 'p7'), true);
    assert.equal(canReview(withCrit(true), 'p5'), false, 'a workspace git knows nothing of');
    assert.equal(canReview(withCrit(false), 'p7'), false);
  });

  it('prUrl takes a page of a PR for the PR', () => {
    assert.equal(prUrl(`${PR}/files#diff`), PR);
  });

  it('canReviewPR takes only a github.com PR, only where the PC has crit', () => {
    assert.equal(canReviewPR(withCrit(true), PR), true);
    for (const other of [null, 'https://github.com/o/r/issues/12', 'https://github.com/o/r', 'https://example.com/o/r/pull/12'])
      assert.equal(canReviewPR(withCrit(true), other), false, String(other));
    assert.equal(canReviewPR(withCrit(false), PR), false);
  });

  it('runningReview finds the review running for an agent or a PR of its Desk', () => {
    const s = withCrit(true, [running({ paneId: 'p7' }), running({ id: 'b', url: PR }), running({ id: 'c', paneId: 'p3', undelivered: 'x' })]);
    assert.equal(runningReview(s, { paneId: 'p7' })?.id, ID);
    assert.equal(runningReview(s, { desk: 'personal', url: `${PR}/files` })?.id, 'b');
    assert.equal(runningReview(s, { desk: 'work', url: PR }), null, "another Desk's");
    assert.equal(runningReview(s, { paneId: 'p3' }), null, 'one finished is no review running');
  });

  it("undelivered lists a Desk's reviews no one took", () => {
    const s = withCrit(true, [running({ paneId: 'p7' }), running({ id: 'c', paneId: 'p3', undelivered: 'x' })]);
    assert.deepEqual(undelivered(s, 'personal').map((r) => r.id), ['c']);
    assert.deepEqual(undelivered(s, 'work'), []);
  });
});

describe('Review diff', () => {
  it("is in an agent row's menu where the PC has crit", async () => {
    await show(withCrit(true));
    assert.equal($(`${ROW} [data-review-open]`), null);
    assert.deepEqual(await rowMenu(), ['Open', 'Review diff', 'Stop agent…']);
  });

  it('opens a blank tab in the tap, with no way back into the app, and asks the bridge for the review', async () => {
    await show(withCrit(true));
    await reviewFromRow();
    assert.deepEqual(tabs.map((t) => t.url), ['']);
    assert.equal(tabs[0].tab!.opener, null);
    assert.equal(tabs[0].tab!.document.body.textContent, 'Starting crit on the PC…');
    const post = reqs.find((q) => q.url === '/api/crit')!;
    assert.deepEqual([post.method, post.body], ['POST', { paneId: 'p7' }]);
  });

  it("sends that tab to the review's one-time link", async () => {
    await show(withCrit(true));
    await reviewFromRow();
    await answer('POST /api/crit', { ok: true, id: ID, open: OPEN });
    assert.deepEqual(calls(tabs[0].tab!.location.replace), [[OPEN]]);
    assert.equal(tabs.length, 1);
  });

  it('with the pop-up blocked, opens the link once it has it, and says where to open it from if still blocked', async () => {
    await show(withCrit(true));
    blocked = true;
    await reviewFromRow();
    await answer('POST /api/crit', { ok: true, id: ID, open: OPEN });
    assert.deepEqual(tabs.map((t) => t.url), ['', OPEN]);
    assert.equal(getToasts().at(-1)?.title, 'The review is ready');
  });

  it('failed, closes the tab and says why', async () => {
    await show(withCrit(true));
    await reviewFromRow();
    await answer('POST /api/crit', { error: { code: 'not_a_repo', message: "the agent isn't in a git checkout" } }, 400);
    assert.equal(calls(tabs[0].tab!.close).length, 1);
    assert.equal(getToasts().at(-1)?.body, "the agent isn't in a git checkout");
  });

  it('is in no menu where the PC has no crit', async () => {
    await show(withCrit(false));
    assert.deepEqual(await rowMenu(), ['Open', 'Stop agent…']);
    await click('[data-todo="t1"]');
    assert.equal($('[data-todo-menu="t1"] [data-action="todo-review"]'), null);
  });

  it('is not on a to-do item whose link is no PR', async () => {
    await show(withCrit(true));
    await click('[data-todo="t2"]');
    assert.equal($('[data-todo-menu="t2"] [data-action="todo-review"]'), null);
    assert.ok(!reqs.some((q) => q.url === '/api/crit'), 'nothing started');
  });
});

describe('a review running', () => {
  const both = () => withCrit(true, [running({ paneId: 'p7' }), running({ id: 'fedcba9876543210', url: PR })]);

  it('marks its agent row and its PR item', async () => {
    await show(both());
    assert.ok($(`${ROW} [data-review-open]`));
    assert.ok($('[data-todo="t1"] [data-review-open]'));
    assert.equal($('[data-todo="t2"] [data-review-open]'), null);
  });

  it("puts Open review and Stop review in the row's menu, Stop sending DELETE /api/crit/<id>", async () => {
    await show(both());
    assert.deepEqual(await rowMenu(), ['Open', 'Open review', 'Stop review', 'Stop agent…']);
    await click('[data-agent-more="p7"] [data-action="review-stop"]');
    assert.ok(sent(`DELETE /api/crit/${ID}`));
    assert.equal(tabs.length, 0);
  });

  it("opens from its PR item's Open review", async () => {
    await show(both());
    await click('[data-todo="t1"]');
    await click('[data-todo-menu="t1"] [data-action="todo-review-open"]');
    assert.deepEqual(reqs.find((q) => q.method === 'POST' && q.url === '/api/crit')!.body, { desk: 'personal', url: `${PR}/files` });
    assert.equal(tabs.length, 1);
  });
});

describe('a finished review no one took', () => {
  const text = 'My review of the changes in /r in crit (yoicks sent it at Finish Review): 1 comment.\n- a.go:4: why?';
  beforeEach(() => show(withCrit(true, [running({ paneId: 'p3', undelivered: text })])));

  it('shows on its Desk, its message hidden', () => {
    assert.match($('[data-kind="review"]')!.textContent!, /Your review in crit finished, but no one could take it/);
    assert.equal($('[data-review-text]'), null);
  });

  it('Show shows its message', async () => {
    await click('[data-action="review-show"]');
    assert.equal($('[data-review-text]')!.textContent, text);
  });

  it('Copy copies its message', async () => {
    const copied: string[] = [];
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText: async (t: string) => { copied.push(t); } } });
    await fire(async () => { $('[data-action="review-copy"]')!.click(); await Promise.resolve(); });
    assert.deepEqual(copied, [text]);
  });

  it('Dismiss deletes it', async () => {
    await click('[data-action="review-dismiss"]');
    assert.ok(sent(`DELETE /api/crit/${ID}`));
  });
});
