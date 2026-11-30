// @vitest-environment happy-dom
// ui/Review.tsx: an agent's or a to-do PR's diff in crit, where the PC has it (the State's `crit`): Review diff in an
// agent row's menu and a PR item's, then the sheet that starts it (POST /api/crit) and shows crit's page in an iframe.
import { afterEach, beforeEach, describe, it, vi } from 'vitest';
import assert from 'node:assert/strict';
import { act } from 'react';
import { setAppState } from '../src/store.ts';
import type { AppState, TodoItem } from '../src/types.ts';
import { AgentRow, agentCards } from '../src/ui/Dashboard.tsx';
import { canReview, canReviewPR, closeReview, openReview, ReviewSheet } from '../src/ui/Review.tsx';
import { Todos } from '../src/ui/Todos.tsx';
import { state as recorded } from './contract.gen.ts';
import { fakeMedia, fire, render } from './render.ts';

const PR = 'https://github.com/o/r/pull/12';
const withCrit = (crit: boolean): AppState => {
  const s = structuredClone(recorded);
  s.crit = crit;
  s.orchestrators[0].todos = [
    { id: 't1', text: 'Review the PR', agent: null, url: PR, due: null, createdAt: 1 },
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

let container: HTMLElement;
let unmount: () => Promise<void>;
const $ = <T extends HTMLElement = HTMLElement>(sel: string): T | null => container.querySelector<T>(sel);
const items = (menu: HTMLElement | null): string[] => [...(menu?.querySelectorAll('[role="menuitem"]') ?? [])].map((e) => e.querySelector('.mantine-Menu-itemLabel')?.firstChild?.textContent ?? e.textContent ?? '');

async function show(state: AppState): Promise<void> {
  setAppState(state);
  const card = agentCards(state).find((c) => c.pane.paneId === 'p7')!;
  ({ container, unmount } = await render(<><AgentRow card={card} /><Todos o={state.orchestrators[0]} now={10} /><ReviewSheet /></>));
}

beforeEach(() => {
  reqs = [];
  unmount = async () => {};
  vi.stubGlobal('fetch', (url: string, init: RequestInit = {}) => new Promise((res) => {
    reqs.push({ method: init.method ?? 'GET', url, body: init.body === undefined ? undefined : JSON.parse(String(init.body)), answered: false,
      answer: (status, body) => res({ ok: status < 400, status, json: async () => body }) });
  }));
  fakeMedia('(min-width: 1024px)', false);
  location.hash = '#/home/personal';
});
afterEach(async () => {
  await fire(() => closeReview());
  await unmount();
  vi.unstubAllGlobals();
});

describe('Review diff', () => {
  it('is there for an agent in a git checkout and a github.com PR, only where the PC has crit', () => {
    const on = withCrit(true);
    assert.equal(canReview(on, 'p7'), true);
    assert.equal(canReview(on, 'p5'), false, 'a workspace git knows nothing of');
    assert.equal(canReview(withCrit(false), 'p7'), false);
    assert.equal(canReviewPR(on, PR), true);
    assert.equal(canReviewPR(on, `${PR}/files#diff`), true, 'a page of the PR');
    for (const other of [null, 'https://github.com/o/r/issues/12', 'https://github.com/o/r', 'https://example.com/o/r/pull/12'])
      assert.equal(canReviewPR(on, other), false, String(other));
    assert.equal(canReviewPR(withCrit(false), PR), false);
  });

  it("an agent row's Review diff starts crit on its pane and shows crit's page; the sheet's ✕ closes it", async () => {
    await show(withCrit(true));
    await fire(() => $('.agent-row[data-pane-id="p7"]')!.click());
    assert.deepEqual(items($('[data-agent-more="p7"]')), ['Open', 'Review diff', 'Stop agent…']);
    await fire(() => $('[data-agent-more="p7"] [data-action="review"]')!.click());
    const sheet = document.querySelector<HTMLElement>('.review-sheet')!;
    assert.ok(sheet, 'the sheet');
    assert.match(sheet.querySelector('.settings-sheet-title')!.textContent!, /^Review · /);
    assert.equal(sheet.querySelector('[data-review-state]')?.getAttribute('data-review-state'), 'starting');
    const post = reqs.find((q) => q.url === '/api/crit')!;
    assert.deepEqual([post.method, post.body], ['POST', { paneId: 'p7' }]);
    await answer('POST /api/crit', { ok: true, path: '/crit/0123456789abcdef/' });
    const frame = document.querySelector<HTMLIFrameElement>('.review-sheet iframe[data-review-frame]')!;
    assert.equal(frame.getAttribute('src'), '/crit/0123456789abcdef/');
    await fire(() => document.querySelector<HTMLElement>('#btn-review-close')!.click());
    assert.equal(document.querySelector('.review-sheet'), null);
  });

  it("a PR item's Review diff starts crit on that PR for its Home; why it can't, in the sheet", async () => {
    await show(withCrit(true));
    await fire(() => $('[data-todo="t1"]')!.click());
    assert.ok($('[data-todo-menu="t1"] [data-action="todo-review"]'), 'a PR');
    await fire(() => $('[data-todo-menu="t1"] [data-action="todo-review"]')!.click());
    assert.equal(document.querySelector('.review-sheet .settings-sheet-title')!.textContent, 'Review · r#12');
    assert.deepEqual(reqs.find((q) => q.url === '/api/crit')!.body, { home: 'personal', url: PR });
    await answer('POST /api/crit', { error: { code: 'no_checkout', message: 'no checkout of o/r is open in herdr' } }, 404);
    const state = document.querySelector('.review-sheet [data-review-state]')!;
    assert.equal(state.getAttribute('data-review-state'), 'error');
    assert.equal(state.textContent, 'no checkout of o/r is open in herdr');
    assert.equal(document.querySelector('.review-sheet iframe'), null);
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

  it('opening a review that is already open does nothing', async () => {
    await show(withCrit(true));
    await fire(() => openReview({ paneId: 'p7' }));
    await fire(() => openReview({ home: 'personal', url: PR }));
    assert.equal(reqs.filter((q) => q.url === '/api/crit').length, 1);
    assert.deepEqual(reqs[0].body, { paneId: 'p7' });
  });
});
