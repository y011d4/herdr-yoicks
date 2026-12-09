// @vitest-environment happy-dom
// questions/QuestionCard.tsx and questions.ts: a blocked worker's question as a card in its Desk's chat (ChatLog.tsx), where it
// sits, what it shows closed and open, the answers it sends, what it does when the screen changed meanwhile, and its row's
// Answer… taking the user to it.
import { afterEach, beforeEach, describe, it, vi } from 'vitest';
import assert from 'node:assert/strict';
import { act } from 'react';
import { DESKTOP_QUERY } from '../shared/composer-keys.ts';
import { clearToasts, getToasts } from '../shared/notify.ts';
import { promptIdentity } from './prompt.ts';
import { READ_SOON } from './questions.ts';
import { setAppState } from '../shared/store.ts';
import { WIDE_QUERY } from '../theme.ts';
import type { TimelineItem } from '../transcript.ts';
import type { AppState, QuestionResponse } from '../types.ts';
import type { ChatLog } from '../chat/pane-view.ts';
import { createChatLog } from '../chat/ChatLog.tsx';
import { HIGHLIGHT_MS } from './QuestionCard.tsx';
import { state as recorded } from '../../test/contract.gen.ts';
import { fakeMedia, fire } from '../../test/render.ts';

const ASK: QuestionResponse = { id: 'toolu_1', questions: [
  { question: 'Which branch?', header: 'Base', multiSelect: false, options: [{ label: 'main', description: 'Ship it' }, { label: 'docs', description: 'Its own branch' }] },
  { question: 'Which sections?', header: 'Sections', multiSelect: true, options: [{ label: 'Fields', description: '' }, { label: 'Errors', description: '' }, { label: 'Examples', description: '' }] },
  { question: 'Which layout?', header: 'Layout', multiSelect: false, options: [{ label: 'Table', description: '', preview: '<b>| a |</b>' }, { label: 'List', description: '', preview: '- a\n- b' }] },
] };
const PERMISSION = ['─'.repeat(40), ' Bash command', ' pnpm test', ' Do you want to proceed?', ' ❯ 1. Yes', '   2. Yes, and always allow pnpm test', '   3. No', '',
  ' Esc to cancel · Tab to amend'].join('\n');

// The bridge: a pane's question and screen (none: no prompt), what a POST gets, and every request.
let questions: Record<string, QuestionResponse>;
let screens: Record<string, string>;
let answer: { status: number; body: unknown };
let reqs: Array<{ method: string; url: string; body: unknown }>;
const posts = () => reqs.filter((q) => q.method === 'POST').map((q) => [q.url, q.body]);
const gets = (what: string) => reqs.filter((q) => q.method === 'GET' && q.url.includes(what)).length;
const flush = (): Promise<void> => act(async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); });

const line = (text: string): TimelineItem => ({ kind: 'user', text, sidechain: false, ts: null });
const BLOCKED = line('[yoicks] w-6: working → blocked');
/** p6 (blocked in the recorded State) named w-6 by herdr; `account`: personal's account lists it too */
function as(status: 'working' | 'blocked', account = false): AppState {
  const s = structuredClone(recorded);
  const p = s.workspaces.flatMap((w) => w.tabs).flatMap((t) => t.panes).find((x) => x.paneId === 'p6')!;
  p.agent!.herdrName = 'w-6';
  p.agent!.status = status;
  if (account) s.orchestrators[0].agents.push('p6');
  return s;
}

let logs: Array<() => void>;
let lastLog: ChatLog; // the last chat() drew: its reset is a Clear's (a fresh session's transcript)
beforeEach(() => {
  logs = [];
  questions = {};
  screens = {};
  answer = { status: 200, body: { ok: true } };
  reqs = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    reqs.push({ method: init.method ?? 'GET', url, body: init.body === undefined ? undefined : JSON.parse(String(init.body)) });
    const pane = decodeURIComponent(url.split('/')[3] ?? '');
    const [status, body] = /\/question$/.test(url) ? [200, questions[pane] ?? { id: '' }]
      : /\/read\?/.test(url) ? [200, { ansi: screens[pane] ?? '' }] : [answer.status, answer.body];
    return { ok: status < 400, status, json: async () => body };
  });
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  clearToasts();
  fakeMedia(WIDE_QUERY, false);
});
afterEach(async () => {
  for (const end of logs) end();
  await act(async () => setAppState(null)); // its panes gone: their questions and cards too
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** A Desk's chat of `items` (`deskName`: personal's, so its other blocked agents' cards come at its end), its questions read. */
async function chat(items: TimelineItem[], { desk = true, deskName }: { desk?: boolean; deskName?: string } = {}): Promise<HTMLElement> {
  const el = document.body.appendChild(document.createElement('div'));
  el.className = 'chat-log';
  const log = lastLog = createChatLog(el, { desk, deskName });
  logs.push(() => { log.destroy(); el.remove(); });
  await act(async () => log.reset(items));
  await flush();
  return el;
}
const card = (el: HTMLElement) => el.querySelector<HTMLElement>('[data-question-card="p6"]');
const click = async (el: HTMLElement, sel: string, i = 0): Promise<void> => {
  await fire(() => card(el)!.querySelectorAll<HTMLElement>(sel)[i].click());
  await flush();
};
const options = (el: HTMLElement): string[] => [...card(el)!.querySelectorAll('.ask-opt-label')].map((e) => e.textContent!);
const step = (el: HTMLElement): string | undefined => card(el)!.querySelector<HTMLInputElement>('[data-card-steps] input:checked')?.value;
function type(el: HTMLElement, text: string): Promise<void> {
  const t = card(el)!.querySelector<HTMLTextAreaElement>('textarea')!;
  return fire(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(t, text);
    t.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

describe("A blocked worker's card in the Desk's chat", () => {
  it("under its last notice, closed: who, how many and their headers, the first question, Answer…; none under an earlier wait's, nor in a pane's chat", async () => {
    questions.p6 = ASK;
    setAppState(as('blocked'));
    const el = await chat([line('[yoicks] w-6: working → done'), line('go on'), BLOCKED, line('[yoicks] w-1: working → done')]);
    assert.equal(gets('/api/panes/p6/question'), 1);
    assert.equal(gets('/read?'), 0, 'its question read, not its screen');
    assert.equal(card(el)!.previousElementSibling!.textContent, '[yoicks] w-6: working → blocked', 'right under that notice');
    assert.match(card(el)!.textContent!, /^w-6asks 3 questionsBase · Sections · LayoutWhich branch\?Answer…Or on its screen: Screen$/);
    assert.equal(card(el)!.dataset.chatPrompt, 'w-6');
    assert.ok(card(await chat([BLOCKED, line('[yoicks] w-6: working → done')])) === null, 'a later notice moved it on');
    assert.ok(card(await chat([BLOCKED], { desk: false })) === null, "a pane's chat");
    await fire(() => setAppState(as('working')));
    assert.ok(card(el) === null, 'gone once the State moves it');
    assert.equal(el.querySelectorAll('.chat-notice').length, 3, 'the notices stay');
  });

  it('Answer… opens it in place and unpins the chat; a tap goes on, ticks and Next, a field of one line, a preview and its notes; Review sends them all', async () => {
    questions.p6 = ASK;
    setAppState(as('blocked'));
    const el = await chat([BLOCKED]);
    let unpins = 0;
    el.addEventListener('unpin', () => unpins++, true);
    await click(el, '[data-action=question-open]');
    assert.equal(unpins, 1);
    assert.deepEqual([step(el), options(el)], ['0', ['main', 'docs', 'Type something', 'Chat about this']]);
    assert.ok(card(el)!.querySelector<HTMLButtonElement>('[data-action=question-next]')!.disabled, 'no Next before an answer');
    await click(el, '.ask-opt', 1); // docs: on to the next
    assert.equal(step(el), '1');
    await click(el, '.ask-opt', 0);
    await click(el, '.ask-opt', 2);
    await click(el, '[data-action=question-own]');
    const own = card(el)!.querySelector<HTMLTextAreaElement>('textarea')!;
    assert.equal(own.getAttribute('enterkeyhint'), 'next');
    await type(el, 'and\nthe empty one');
    assert.equal(own.value, 'and the empty one', 'one line: a newline is a space');
    await fire(() => own.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))); // Enter goes on, on a phone too
    await flush();
    assert.equal(step(el), '2');
    assert.deepEqual(options(el), ['Table', 'List', 'Chat about this'], 'previews: no Type something');
    assert.ok(card(el)!.querySelector('[data-preview]') === null, 'none picked: no preview');
    await click(el, '.ask-opt', 0);
    assert.equal(step(el), '2', 'a pick with a preview stays, for its notes');
    assert.equal(card(el)!.querySelector('[data-preview]')!.textContent, '<b>| a |</b>', 'the model\'s text as text');
    await click(el, '.ask-opt', 1);
    await type(el, 'sorted');
    await click(el, '[data-action=question-next]');
    assert.equal(step(el), '3');
    const review = [...card(el)!.querySelectorAll('[data-review] > div')].map((r) => r.textContent);
    assert.deepEqual(review, ['Which branch?docsEdit', 'Which sections?Fields, Examples, and the empty oneEdit', 'Which layout?ListNotes: sortedEdit']);
    await click(el, '[data-action=question-edit]', 0);
    assert.equal(step(el), '0', 'Edit: back on it');
    await click(el, '[data-card-steps] input', 3); // its step: Review again
    await click(el, '[data-action=question-send]');
    assert.deepEqual(posts(), [['/api/panes/p6/answer', { id: 'toolu_1', answers: [
      { pick: ['docs'] }, { pick: ['Fields', 'Examples'], text: 'and the empty one' }, { pick: ['List'], notes: 'sorted' }] }]]);
    assert.equal(card(el)!.querySelector('[data-sent]')!.textContent, '✓ You answered docs · Fields, Examples, and the empty one · List');
  });

  it("closed, opened again or drawn anew, it keeps what it was given; a question's only tap sends it", async () => {
    questions.p6 = ASK;
    setAppState(as('blocked'));
    const el = await chat([BLOCKED]);
    await click(el, '[data-action=question-open]');
    await click(el, '.ask-opt', 0);
    await click(el, '[data-action=question-close]');
    assert.ok(card(el)!.querySelector('[data-action=question-open]'));
    const again = await chat([BLOCKED]); // the chat drawn anew (a reset)
    assert.ok(card(again)!.querySelector('[data-action=question-open]'), 'closed there too');
    await click(again, '[data-action=question-open]');
    assert.equal(step(again), '1', 'where it was left, its answer in it');
    await click(again, '[data-card-steps] input', 0);
    assert.equal(card(again)!.querySelector<HTMLElement>('.ask-opt[aria-pressed=true] .ask-opt-label')!.textContent, 'main');
    questions.p6 = { id: 'toolu_2', questions: [ASK.questions[0]] };
    await fire(() => setAppState(as('working')));
    await fire(() => setAppState(as('blocked'))); // its next wait: a question of one, read afresh
    const one = await chat([BLOCKED]);
    await click(one, '[data-action=question-open]');
    assert.ok(card(one)!.querySelector('[data-card-steps]') === null, 'one question: no steps');
    await click(one, '.ask-opt', 0);
    assert.deepEqual(posts(), [['/api/panes/p6/answer', { id: 'toolu_2', answers: [{ pick: ['main'] }] }]]);
  });

  it('refused as the screen changed (409): said, its question read again, open at the one it stopped at', async () => {
    questions.p6 = ASK;
    setAppState(as('blocked'));
    const el = await chat([BLOCKED]);
    await click(el, '[data-action=question-open]');
    await click(el, '.ask-opt', 0);
    await click(el, '.ask-opt', 0);
    await click(el, '[data-action=question-next]');
    await click(el, '.ask-opt', 0);
    await click(el, '[data-action=question-next]');
    answer = { status: 409, body: { error: { code: 'question_changed', message: 'the screen changed' }, step: 1 } };
    const reads = gets('/question');
    await click(el, '[data-action=question-send]');
    assert.equal(getToasts().at(-1)!.title, 'Question changed');
    assert.equal(gets('/question'), reads + 1, 'read again');
    assert.equal(step(el), '1');
    assert.ok(card(el)!.querySelector('[data-sent]') === null);
  });

  it('Chat about this: its words to the worker, not the Desk, the questions declined', async () => {
    questions.p6 = ASK;
    setAppState(as('blocked'));
    const el = await chat([BLOCKED]);
    await click(el, '[data-action=question-open]');
    await click(el, '[data-action=question-chat]');
    await type(el, 'Wait for #12');
    assert.equal(card(el)!.querySelector('[data-action=question-chat-send]')!.textContent, 'Send to w-6');
    await click(el, '[data-action=question-chat-send]');
    assert.deepEqual(posts(), [['/api/panes/p6/answer', { id: 'toolu_1', chat: 'Wait for #12' }]]);
  });

  it("no question in its transcript: its screen's prompt; a permission always open, every answer; a tap presses it, its No with words for the worker", async () => {
    vi.useFakeTimers();
    screens.p6 = PERMISSION;
    setAppState(as('blocked'));
    const el = await chat([BLOCKED]);
    assert.equal(gets('/read?'), 0, 'none counts before a second look');
    await act(async () => { await vi.advanceTimersByTimeAsync(READ_SOON); });
    await flush();
    assert.equal(gets('/question'), 2);
    assert.equal(gets('/read?'), 1);
    assert.deepEqual(options(el), ['Yes', 'Yes, and always allow pnpm test', 'No']);
    assert.match(card(el)!.textContent!, /^w-6asks for permission/);
    await click(el, '[data-answer="3"]');
    await type(el, 'Run only the unit tests');
    await click(el, '[data-action=question-no]');
    const id = promptIdentity(PERMISSION);
    assert.deepEqual(posts(), [['/api/panes/p6/answer', { prompt: id, press: '3', text: 'Run only the unit tests' }]]);
    assert.equal(card(el)!.querySelector('[data-sent]')!.textContent, '✓ You answered No');
  });

  it('nothing read (no question, no prompt on its screen): no card, the notice alone', async () => {
    vi.useFakeTimers();
    setAppState(as('blocked'));
    const el = await chat([BLOCKED]);
    await act(async () => { await vi.advanceTimersByTimeAsync(READ_SOON); });
    await flush();
    assert.ok(card(el) === null);
  });

  it("its row's Answer… (nav.ts's answerAgent, an `answer` event): opened, its top at the chat's, unpinned, marked 2 s; the focus on its first option with a mouse only", async () => {
    const mouse = fakeMedia(DESKTOP_QUERY, false);
    questions.p6 = ASK;
    setAppState(as('blocked'));
    const el = await chat([line('earlier'), BLOCKED]);
    let unpins = 0;
    el.addEventListener('unpin', () => unpins++, true);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    el.getBoundingClientRect = () => ({ top: 50 }) as DOMRect;
    card(el)!.getBoundingClientRect = () => ({ top: 350 }) as DOMRect;
    await fire(() => card(el)!.dispatchEvent(new Event('answer')));
    assert.ok(card(el)!.querySelector('[data-card-head]'), 'open');
    assert.deepEqual([unpins, el.scrollTop, card(el)!.dataset.highlight], [1, 300, '']);
    assert.ok(!card(el)!.contains(document.activeElement), "no focus on a phone: its keyboard would come up");
    await act(async () => { vi.advanceTimersByTime(HIGHLIGHT_MS - 1); });
    assert.equal(card(el)!.dataset.highlight, '');
    await act(async () => { vi.advanceTimersByTime(1); });
    assert.equal(card(el)!.dataset.highlight, undefined, 'for 2 s');
    // open already (scrolled away meanwhile), with a mouse: its top at the chat's again, the focus on its first option
    await mouse(true);
    el.scrollTop = 0;
    await fire(() => card(el)!.dispatchEvent(new Event('answer')));
    assert.deepEqual([unpins, el.scrollTop, card(el)!.dataset.highlight], [2, 300, '']);
    assert.ok(document.activeElement === card(el)!.querySelector('.ask-opt'));
  });

  it("at the chat's end, the Desk's other blocked agents (no notice of theirs); a notice coming later leaves it there", async () => {
    questions.p6 = ASK;
    setAppState(as('blocked', true));
    const el = await chat([line('hello')], { deskName: 'personal' });
    assert.ok(el.lastElementChild === card(el), 'after the items');
    assert.equal(card(el)!.dataset.chatPrompt, 'w-6');
    const later = await chat([line('hello'), BLOCKED, line('more')], { deskName: 'personal' });
    assert.ok(later.lastElementChild === card(later), 'where it was first drawn');
    assert.equal(later.querySelectorAll('[data-question-card]').length, 1);
    assert.ok(card(await chat([line('hello')])) === null, "no Desk's name: no end");
  });

  it("blocked again before its notice came in (its last one says it went on): at the chat's end, not under the earlier wait's", async () => {
    questions.p6 = ASK;
    setAppState(as('blocked', true));
    const el = await chat([BLOCKED, line('[yoicks] w-6: blocked → working')], { deskName: 'personal' });
    assert.ok(card(el) !== null && el.lastElementChild === card(el));
  });

  it("under its notice while the chat has it; a Clear (a fresh session, the notice gone) leaves it at the chat's end, as it was, and there it stays", async () => {
    questions.p6 = ASK;
    setAppState(as('blocked', true));
    const el = await chat([line('hello'), BLOCKED], { deskName: 'personal' });
    assert.equal(card(el)!.previousElementSibling!.textContent, '[yoicks] w-6: working → blocked', 'under its notice');
    await click(el, '[data-action=question-open]');
    await act(async () => lastLog.reset([])); // a Clear: the new session's transcript, empty
    await flush();
    assert.ok(card(el) !== null && el.lastElementChild === card(el), 'at the end of the empty chat');
    assert.ok(card(el)!.querySelector('[data-card-head]') !== null, 'open, as it was');
    await act(async () => lastLog.reset([line('hello again'), BLOCKED]));
    await flush();
    assert.ok(el.lastElementChild === card(el), 'its notice coming back leaves it at the end');
    assert.equal(el.querySelectorAll('[data-question-card]').length, 1);
    // its wait over, the next one starts afresh: under its notice
    await act(async () => setAppState(as('working', true)));
    await act(async () => setAppState(as('blocked', true)));
    await flush();
    assert.equal(card(el)!.previousElementSibling!.textContent, '[yoicks] w-6: working → blocked');
  });
});
