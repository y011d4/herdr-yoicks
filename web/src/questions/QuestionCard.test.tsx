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
/** p6 blocked on `questions.p6` (ASK unless set), in a Desk's chat of `items`; with a `deskName`, of that Desk's account. */
function asking(items: TimelineItem[] = [BLOCKED], opts: { desk?: boolean; deskName?: string } = {}): Promise<HTMLElement> {
  questions.p6 ??= ASK;
  setAppState(as('blocked', !!opts.deskName));
  return chat(items, opts);
}
const card = (el: HTMLElement) => el.querySelector<HTMLElement>('[data-question-card="p6"]');
const click = async (el: HTMLElement, sel: string, i = 0): Promise<void> => {
  await fire(() => card(el)!.querySelectorAll<HTMLElement>(sel)[i].click());
  await flush();
};
const open = (el: HTMLElement) => click(el, '[data-action=question-open]');
const options = (el: HTMLElement): string[] => [...card(el)!.querySelectorAll('.ask-opt-label')].map((e) => e.textContent!);
const step = (el: HTMLElement): string | undefined => card(el)!.querySelector<HTMLInputElement>('[data-card-steps] input:checked')?.value;
const notice = (el: HTMLElement): string | null | undefined => card(el)!.previousElementSibling?.textContent;
const atEnd = (el: HTMLElement): boolean => card(el) !== null && el.lastElementChild === card(el);
function type(el: HTMLElement, text: string): Promise<void> {
  const t = card(el)!.querySelector<HTMLTextAreaElement>('textarea')!;
  return fire(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(t, text);
    t.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
const enter = async (el: HTMLElement): Promise<void> => {
  await fire(() => card(el)!.querySelector('textarea')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
  await flush();
};
/** Opened, docs and Fields picked: on Layout, the question with previews. */
async function toLayout(el: HTMLElement): Promise<void> {
  await open(el);
  await click(el, '.ask-opt', 1);
  await click(el, '.ask-opt', 0);
  await click(el, '[data-action=question-next]');
}
/** Every question answered (docs; Fields, Examples and a typed one; List with notes): on Review. */
async function answerAll(el: HTMLElement): Promise<void> {
  await open(el);
  await click(el, '.ask-opt', 1);
  await click(el, '.ask-opt', 0);
  await click(el, '.ask-opt', 2);
  await click(el, '[data-action=question-own]');
  await type(el, 'and the empty one');
  await click(el, '[data-action=question-next]');
  await click(el, '.ask-opt', 0);
  await click(el, '.ask-opt', 1);
  await type(el, 'sorted');
  await click(el, '[data-action=question-next]');
}

describe("A blocked worker's card in the Desk's chat", () => {
  const AMID = [line('[yoicks] w-6: working → done'), line('go on'), BLOCKED, line('[yoicks] w-1: working → done')];

  it('reads its question from its transcript, not its screen', async () => {
    await asking(AMID);
    assert.equal(gets('/api/panes/p6/question'), 1);
    assert.equal(gets('/read?'), 0);
  });

  it('sits closed under its blocked notice, with who asks, the headers, the first question and Answer…', async () => {
    const el = await asking(AMID);
    assert.equal(notice(el), '[yoicks] w-6: working → blocked');
    assert.match(card(el)!.textContent!, /^w-6asks 3 questionsBase · Sections · LayoutWhich branch\?Answer…Or on its screen: Screen$/);
    assert.equal(card(el)!.dataset.chatPrompt, 'w-6');
  });

  it("is not drawn under a wait its worker's later notice ended", async () => {
    assert.ok(card(await asking([BLOCKED, line('[yoicks] w-6: working → done')])) === null);
  });

  it("is not drawn in a pane's chat", async () => {
    assert.ok(card(await asking([BLOCKED], { desk: false })) === null);
  });

  it('goes once the State moves its worker on, its notices staying', async () => {
    const el = await asking(AMID);
    await fire(() => setAppState(as('working')));
    assert.ok(card(el) === null);
    assert.equal(el.querySelectorAll('.chat-notice').length, 3);
  });

  it('draws nothing while neither its transcript nor its screen has a question', async () => {
    vi.useFakeTimers();
    questions.p6 = { id: '' };
    const el = await asking();
    await act(async () => { await vi.advanceTimersByTimeAsync(READ_SOON); });
    await flush();
    assert.ok(card(el) === null);
  });
});

describe('a question card, open', () => {
  it('Answer… opens it at its first question and unpins the chat', async () => {
    const el = await asking();
    let unpins = 0;
    el.addEventListener('unpin', () => unpins++, true);
    await open(el);
    assert.equal(unpins, 1);
    assert.deepEqual([step(el), options(el)], ['0', ['main', 'docs', 'Type something', 'Chat about this']]);
  });

  it('has Next off until the question has an answer', async () => {
    const el = await asking();
    await open(el);
    assert.ok(card(el)!.querySelector<HTMLButtonElement>('[data-action=question-next]')!.disabled);
  });

  it("goes on to the next question at a single choice's tap", async () => {
    const el = await asking();
    await open(el);
    await click(el, '.ask-opt', 1);
    assert.equal(step(el), '1');
  });

  it('takes Type something as one line, a newline typed being a space, whose Enter goes on', async () => {
    const el = await asking();
    await open(el);
    await click(el, '.ask-opt', 1);
    await click(el, '[data-action=question-own]');
    assert.equal(card(el)!.querySelector('textarea')!.getAttribute('enterkeyhint'), 'next');
    await type(el, 'and\nthe empty one');
    assert.equal(card(el)!.querySelector('textarea')!.value, 'and the empty one');
    await enter(el); // on a phone too
    assert.equal(step(el), '2');
  });

  it('has no Type something and no preview on a question with previews before a pick', async () => {
    const el = await asking();
    await toLayout(el);
    assert.deepEqual(options(el), ['Table', 'List', 'Chat about this']);
    assert.ok(card(el)!.querySelector('[data-preview]') === null);
  });

  it('stays on a question with previews at a pick, for its notes, its preview shown as text', async () => {
    const el = await asking();
    await toLayout(el);
    await click(el, '.ask-opt', 0);
    assert.equal(step(el), '2');
    assert.equal(card(el)!.querySelector('[data-preview]')!.textContent, '<b>| a |</b>');
  });

  it("lists every answer in Review, with a preview's notes", async () => {
    const el = await asking();
    await answerAll(el);
    assert.equal(step(el), '3');
    assert.deepEqual([...card(el)!.querySelectorAll('[data-review] > div')].map((r) => r.textContent),
      ['Which branch?docsEdit', 'Which sections?Fields, Examples, and the empty oneEdit', 'Which layout?ListNotes: sortedEdit']);
  });

  it("goes back to a question at Review's Edit", async () => {
    const el = await asking();
    await answerAll(el);
    await click(el, '[data-action=question-edit]', 0);
    assert.equal(step(el), '0');
  });

  it('sends every answer in one POST from Review, and says what was answered', async () => {
    const el = await asking();
    await answerAll(el);
    await click(el, '[data-action=question-send]');
    assert.deepEqual(posts(), [['/api/panes/p6/answer', { id: 'toolu_1', answers: [
      { pick: ['docs'] }, { pick: ['Fields', 'Examples'], text: 'and the empty one' }, { pick: ['List'], notes: 'sorted' }] }]]);
    assert.equal(card(el)!.querySelector('[data-sent]')!.textContent, '✓ You answered docs · Fields, Examples, and the empty one · List');
  });

  it('keeps what it was given when closed and drawn anew', async () => {
    const el = await asking();
    await open(el);
    await click(el, '.ask-opt', 0);
    await click(el, '[data-action=question-close]');
    assert.ok(card(el)!.querySelector('[data-action=question-open]'));
    const again = await chat([BLOCKED]); // the chat drawn anew (a reset)
    assert.ok(card(again)!.querySelector('[data-action=question-open]'), 'closed there too');
    await open(again);
    assert.equal(step(again), '1', 'where it was left');
    await click(again, '[data-card-steps] input', 0);
    assert.equal(card(again)!.querySelector<HTMLElement>('.ask-opt[aria-pressed=true] .ask-opt-label')!.textContent, 'main');
  });

  it('has no steps for a single question, whose only tap sends it', async () => {
    questions.p6 = { id: 'toolu_2', questions: [ASK.questions[0]] };
    const el = await asking();
    await open(el);
    assert.ok(card(el)!.querySelector('[data-card-steps]') === null);
    await click(el, '.ask-opt', 0);
    assert.deepEqual(posts(), [['/api/panes/p6/answer', { id: 'toolu_2', answers: [{ pick: ['main'] }] }]]);
  });

  it("reads its worker's next wait's question afresh", async () => {
    await asking();
    questions.p6 = { id: 'toolu_2', questions: [ASK.questions[0]] };
    await fire(() => setAppState(as('working')));
    await fire(() => setAppState(as('blocked')));
    assert.match(card(await chat([BLOCKED]))!.textContent!, /^w-6asks a questionWhich branch\?/);
  });

  it('on a 409 question_changed says so, reads the question again and opens at the step it stopped at', async () => {
    const el = await asking();
    await open(el);
    await click(el, '.ask-opt', 0);
    await click(el, '.ask-opt', 0);
    await click(el, '[data-action=question-next]');
    await click(el, '.ask-opt', 0);
    await click(el, '[data-action=question-next]');
    answer = { status: 409, body: { error: { code: 'question_changed', message: 'the screen changed' }, step: 1 } };
    const reads = gets('/question');
    await click(el, '[data-action=question-send]');
    assert.equal(getToasts().at(-1)!.title, 'Question changed');
    assert.equal(gets('/question'), reads + 1);
    assert.equal(step(el), '1');
    assert.ok(card(el)!.querySelector('[data-sent]') === null);
  });

  it('Chat about this sends its words to the worker, not the Desk, declining the questions', async () => {
    const el = await asking();
    await open(el);
    await click(el, '[data-action=question-chat]');
    await type(el, 'Wait for #12');
    assert.equal(card(el)!.querySelector('[data-action=question-chat-send]')!.textContent, 'Send to w-6');
    await click(el, '[data-action=question-chat-send]');
    assert.deepEqual(posts(), [['/api/panes/p6/answer', { id: 'toolu_1', chat: 'Wait for #12' }]]);
  });
});

describe("a question card read off its worker's screen", () => {
  /** p6 blocked on PERMISSION, with no question in its transcript; `look`: the second look made. */
  async function permission(look = true): Promise<HTMLElement> {
    vi.useFakeTimers();
    screens.p6 = PERMISSION;
    questions.p6 = { id: '' };
    const el = await asking();
    if (look) {
      await act(async () => { await vi.advanceTimersByTimeAsync(READ_SOON); });
      await flush();
    }
    return el;
  }

  it('reads the screen once a second look finds no question either', async () => {
    await permission(false);
    assert.equal(gets('/read?'), 0);
    await act(async () => { await vi.advanceTimersByTimeAsync(READ_SOON); });
    await flush();
    assert.deepEqual([gets('/question'), gets('/read?')], [2, 1]);
  });

  it('shows a permission open, with every answer', async () => {
    const el = await permission();
    assert.deepEqual(options(el), ['Yes', 'Yes, and always allow pnpm test', 'No']);
    assert.match(card(el)!.textContent!, /^w-6asks for permission/);
  });

  it("sends a permission's No with the words for the worker", async () => {
    const el = await permission();
    await click(el, '[data-answer="3"]');
    await type(el, 'Run only the unit tests');
    await click(el, '[data-action=question-no]');
    assert.deepEqual(posts(), [['/api/panes/p6/answer', { prompt: promptIdentity(PERMISSION), press: '3', text: 'Run only the unit tests' }]]);
    assert.equal(card(el)!.querySelector('[data-sent]')!.textContent, '✓ You answered No');
  });
});

// its row's Answer…: nav.ts's answerAgent sends the card an `answer` event
describe("a question card's answer event", () => {
  let el: HTMLElement;
  let unpins: number;
  let mouse: (on: boolean) => Promise<void>;
  beforeEach(async () => {
    mouse = fakeMedia(DESKTOP_QUERY, false);
    el = await asking([line('earlier'), BLOCKED]);
    unpins = 0;
    el.addEventListener('unpin', () => unpins++, true);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    el.getBoundingClientRect = () => ({ top: 50 }) as DOMRect;
    card(el)!.getBoundingClientRect = () => ({ top: 350 }) as DOMRect;
  });
  const answerEvent = () => fire(() => card(el)!.dispatchEvent(new Event('answer')));

  it("opens the card, its top at the chat's, and unpins the chat", async () => {
    await answerEvent();
    assert.ok(card(el)!.querySelector('[data-card-head]'));
    assert.deepEqual([unpins, el.scrollTop], [1, 300]);
  });

  it('marks it for HIGHLIGHT_MS', async () => {
    await answerEvent();
    assert.equal(card(el)!.dataset.highlight, '');
    await act(async () => { vi.advanceTimersByTime(HIGHLIGHT_MS - 1); });
    assert.equal(card(el)!.dataset.highlight, '');
    await act(async () => { vi.advanceTimersByTime(1); });
    assert.equal(card(el)!.dataset.highlight, undefined);
  });

  it("leaves the focus alone on a phone, where its keyboard would come up", async () => {
    await answerEvent();
    assert.ok(!card(el)!.contains(document.activeElement));
  });

  it('on an open card with a mouse, brings its top back to the chat\'s and focuses its first option', async () => {
    await answerEvent();
    await mouse(true);
    el.scrollTop = 0;
    await answerEvent();
    assert.deepEqual([unpins, el.scrollTop, card(el)!.dataset.highlight], [2, 300, '']);
    assert.ok(document.activeElement === card(el)!.querySelector('.ask-opt'));
  });
});

describe("a question card at the chat's end", () => {
  const DESK = { deskName: 'personal' };

  it("comes for a blocked agent of the Desk's account with no notice", async () => {
    const el = await asking([line('hello')], DESK);
    assert.ok(atEnd(el));
    assert.equal(card(el)!.dataset.chatPrompt, 'w-6');
  });

  it('stays there when its notice comes later', async () => {
    await asking([line('hello')], DESK);
    const later = await chat([line('hello'), BLOCKED, line('more')], DESK);
    assert.ok(atEnd(later));
    assert.equal(later.querySelectorAll('[data-question-card]').length, 1);
  });

  it('is not drawn in a chat with no Desk name', async () => {
    questions.p6 = ASK;
    setAppState(as('blocked', true));
    assert.ok(card(await chat([line('hello')])) === null);
  });

  it('comes when the worker was blocked again before its notice (its last one says it went on)', async () => {
    assert.ok(atEnd(await asking([BLOCKED, line('[yoicks] w-6: blocked → working')], DESK)));
  });

  describe('after a Clear (a fresh session, its notice gone)', () => {
    let el: HTMLElement;
    beforeEach(async () => {
      el = await asking([line('hello'), BLOCKED], DESK);
      assert.equal(notice(el), '[yoicks] w-6: working → blocked');
      await open(el);
      await act(async () => lastLog.reset([])); // the new session's transcript, empty
      await flush();
    });
    const noticeAgain = async () => { await act(async () => lastLog.reset([line('hello again'), BLOCKED])); await flush(); };

    it('is at the end of the empty chat, open as it was', () => {
      assert.ok(atEnd(el));
      assert.ok(card(el)!.querySelector('[data-card-head]') !== null);
    });

    it('stays at the end when its notice comes back', async () => {
      await noticeAgain();
      assert.ok(atEnd(el));
      assert.equal(el.querySelectorAll('[data-question-card]').length, 1);
    });

    it("sits under its notice again at its worker's next wait", async () => {
      await noticeAgain();
      await act(async () => setAppState(as('working', true)));
      await act(async () => setAppState(as('blocked', true)));
      await flush();
      assert.equal(notice(el), '[yoicks] w-6: working → blocked');
    });
  });
});
