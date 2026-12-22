// @vitest-environment happy-dom
// questions/QuestionCard.tsx and questions.ts: a blocked worker's question as a card in its Desk's chat (ChatLog.tsx), where it
// sits, what it shows closed and open, the answers it sends, what it does when the screen changed meanwhile, and its row's
// Answer… taking the user to it. On test/rows.ts's recorded State and its p6, w-6.

import assert from 'node:assert/strict';
import { act } from 'react';
import { afterEach, beforeEach, describe, it, vi } from 'vitest';
import { createChatLog } from '../chat/ChatLog.tsx';
import type { ChatLog } from '../chat/pane-view.ts';
import { DESKTOP_QUERY } from '../shared/composer-keys.ts';
import { getToasts } from '../shared/notify.ts';
import { setAppState } from '../shared/store.ts';
import type { TimelineItem } from '../transcript.ts';
import { promptIdentity } from './prompt.ts';
import '../chat/post-keys.ts';
import { fakeMedia, fire } from '../../test/render.ts';
import { ASK, bridge, cleanup, flush, gets, look, PERMISSION, p6, setup } from '../../test/rows.ts';
import { HIGHLIGHT_MS } from './QuestionCard.tsx';

const posts = () => bridge.reqs.filter((q) => q.method === 'POST').map((q) => [q.url, q.body]);
const line = (text: string): TimelineItem => ({ kind: 'user', text, sidechain: false, ts: null });
const BLOCKED = line('[yoicks] w-6: working → blocked');

let logs: Array<() => void>;
let lastLog: ChatLog; // the last chat() drew: its reset is a Clear's (a fresh session's transcript)
beforeEach(() => {
  logs = [];
  setup(false);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
});
afterEach(async () => {
  for (const end of logs) end();
  await act(async () => setAppState(null)); // under the test's own timers: its panes' questions and cards gone too
  await cleanup();
});

/** A Desk's chat of `items` (`deskName`: personal's, so its other blocked agents' cards come at its end), its questions read. */
async function chat(
  items: TimelineItem[],
  { desk = true, deskName }: { desk?: boolean; deskName?: string } = {},
): Promise<HTMLElement> {
  const el = document.body.appendChild(document.createElement('div'));
  el.className = 'chat-log';
  const log = createChatLog(el, { desk, deskName });
  lastLog = log;
  logs.push(() => {
    log.destroy();
    el.remove();
  });
  await act(async () => log.reset(items));
  await flush();
  return el;
}
/** p6 blocked on `bridge.questions.p6` (ASK unless set), in a Desk's chat of `items`; with a `deskName`, of its account. */
function asking(
  items: TimelineItem[] = [BLOCKED],
  opts: { desk?: boolean; deskName?: string } = {},
): Promise<HTMLElement> {
  bridge.questions.p6 ??= ASK;
  setAppState(p6('blocked', !!opts.deskName));
  return chat(items, opts);
}
const card = (el: HTMLElement) => el.querySelector<HTMLElement>('[data-question-card="p6"]');
const click = async (el: HTMLElement, sel: string, i = 0): Promise<void> => {
  await fire(() => card(el)!.querySelectorAll<HTMLElement>(sel)[i].click());
  await flush();
};
const open = (el: HTMLElement) => click(el, '[data-action=question-open]');
const options = (el: HTMLElement): string[] =>
  [...card(el)!.querySelectorAll('.ask-opt-label')].map((e) => e.textContent!);
const step = (el: HTMLElement): string | undefined =>
  card(el)!.querySelector<HTMLInputElement>('[data-card-steps] input:checked')?.value;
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
  await fire(() =>
    card(el)!
      .querySelector('textarea')!
      .dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })),
  );
  await flush();
};
/** From the first question, docs and Fields picked: on Layout, the question with previews. */
async function toLayout(el: HTMLElement): Promise<void> {
  await click(el, '.ask-opt', 1);
  await click(el, '.ask-opt', 0);
  await click(el, '[data-action=question-next]');
}
/** From the first question, every question answered (docs; Fields, Examples and a typed one; List with notes): on Review. */
async function answerAll(el: HTMLElement): Promise<void> {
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
  describe('amid other notices', () => {
    let el: HTMLElement;
    beforeEach(async () => {
      el = await asking([
        line('[yoicks] w-6: working → done'),
        line('go on'),
        BLOCKED,
        line('[yoicks] w-1: working → done'),
      ]);
    });

    it('reads its question from its transcript, not its screen', () =>
      assert.deepEqual([gets('/question'), gets('/read?')], [['p6'], []]));

    it('sits closed under its blocked notice, with who asks, the headers, the first question and Answer…', () => {
      assert.deepEqual([notice(el), card(el)!.dataset.chatPrompt], ['[yoicks] w-6: working → blocked', 'w-6']);
      assert.match(
        card(el)!.textContent!,
        /^w-6asks 3 questionsBase · Sections · LayoutWhich branch\?Answer…Or on its screen: Screen$/,
      );
    });

    it('goes once the State moves its worker on, its notices staying', async () => {
      await fire(() => setAppState(p6('working')));
      assert.deepEqual([card(el), el.querySelectorAll('.chat-notice').length], [null, 3]);
    });
  });

  it("is not drawn under a wait its worker's later notice ended", async () => {
    assert.ok(card(await asking([BLOCKED, line('[yoicks] w-6: working → done')])) === null);
  });

  it("is not drawn in a pane's chat", async () => assert.ok(card(await asking([BLOCKED], { desk: false })) === null));

  it('draws nothing while neither its transcript nor its screen has a question', async () => {
    vi.useFakeTimers();
    bridge.questions.p6 = { id: '' };
    const el = await asking();
    await look();
    assert.ok(card(el) === null);
  });

  it('has no steps for a single question, whose only tap sends it', async () => {
    bridge.questions.p6 = { id: 'toolu_2', questions: [ASK.questions[0]] };
    const el = await asking();
    await open(el);
    assert.ok(card(el)!.querySelector('[data-card-steps]') === null);
    await click(el, '.ask-opt', 0);
    assert.deepEqual(posts(), [['/api/panes/p6/answer', { id: 'toolu_2', answers: [{ pick: ['main'] }] }]]);
  });

  it("reads its worker's next wait's question afresh", async () => {
    await asking();
    bridge.questions.p6 = { id: 'toolu_2', questions: [ASK.questions[0]] };
    await fire(() => setAppState(p6('working')));
    await fire(() => setAppState(p6('blocked')));
    assert.match(card(await chat([BLOCKED]))!.textContent!, /^w-6asks a questionWhich branch\?/);
  });
});

describe('a question card, open', () => {
  let el: HTMLElement;
  let unpins: number;
  beforeEach(async () => {
    el = await asking();
    unpins = 0;
    el.addEventListener('unpin', () => unpins++, true);
    await open(el);
  });

  it('Answer… opens it at its first question and unpins the chat', () => {
    assert.deepEqual([unpins, step(el), options(el)], [1, '0', ['main', 'docs', 'Type something', 'Chat about this']]);
  });

  it('has Next off until the question has an answer', () =>
    assert.ok(card(el)!.querySelector<HTMLButtonElement>('[data-action=question-next]')!.disabled));

  it("goes on to the next question at a single choice's tap", async () => {
    await click(el, '.ask-opt', 1);
    assert.equal(step(el), '1');
  });

  it('takes Type something as one line, a newline typed being a space, whose Enter goes on', async () => {
    await click(el, '.ask-opt', 1);
    await click(el, '[data-action=question-own]');
    assert.equal(card(el)!.querySelector('textarea')!.getAttribute('enterkeyhint'), 'next');
    await type(el, 'and\nthe empty one');
    assert.equal(card(el)!.querySelector('textarea')!.value, 'and the empty one');
    await enter(el); // on a phone too
    assert.equal(step(el), '2');
  });

  it('has no Type something and no preview on a question with previews before a pick', async () => {
    await toLayout(el);
    assert.deepEqual(
      [options(el), card(el)!.querySelector('[data-preview]')],
      [['Table', 'List', 'Chat about this'], null],
    );
  });

  it('stays on a question with previews at a pick, for its notes, its preview shown as text', async () => {
    await toLayout(el);
    await click(el, '.ask-opt', 0);
    assert.deepEqual([step(el), card(el)!.querySelector('[data-preview]')!.textContent], ['2', '<b>| a |</b>']);
  });

  describe('on Review, every question answered', () => {
    beforeEach(() => answerAll(el));

    it("lists every answer, with a preview's notes", () => {
      assert.deepEqual(
        [step(el), [...card(el)!.querySelectorAll('[data-review] > div')].map((r) => r.textContent)],
        [
          '3',
          [
            'Which branch?docsEdit',
            'Which sections?Fields, Examples, and the empty oneEdit',
            'Which layout?ListNotes: sortedEdit',
          ],
        ],
      );
    });

    it('goes back to a question at its Edit', async () => {
      await click(el, '[data-action=question-edit]', 0);
      assert.equal(step(el), '0');
    });

    it('sends every answer in one POST, and says what was answered', async () => {
      await click(el, '[data-action=question-send]');
      assert.deepEqual(posts(), [
        [
          '/api/panes/p6/answer',
          {
            id: 'toolu_1',
            answers: [
              { pick: ['docs'] },
              { pick: ['Fields', 'Examples'], text: 'and the empty one' },
              { pick: ['List'], notes: 'sorted' },
            ],
          },
        ],
      ]);
      assert.equal(
        card(el)!.querySelector('[data-sent]')!.textContent,
        '✓ You answered docs · Fields, Examples, and the empty one · List',
      );
    });
  });

  it('keeps what it was given when closed and drawn anew', async () => {
    await click(el, '.ask-opt', 0);
    await click(el, '[data-action=question-close]');
    assert.ok(card(el)!.querySelector('[data-action=question-open]'));
    const again = await chat([BLOCKED]); // the chat drawn anew (a reset)
    assert.ok(card(again)!.querySelector('[data-action=question-open]'), 'closed there too');
    await open(again);
    assert.equal(step(again), '1', 'where it was left');
    await click(again, '[data-card-steps] input', 0);
    assert.equal(
      card(again)!.querySelector<HTMLElement>('.ask-opt[aria-pressed=true] .ask-opt-label')!.textContent,
      'main',
    );
  });

  it('on a 409 question_changed says so, reads the question again and opens at the step it stopped at', async () => {
    await click(el, '.ask-opt', 0);
    await click(el, '.ask-opt', 0);
    await click(el, '[data-action=question-next]');
    await click(el, '.ask-opt', 0);
    await click(el, '[data-action=question-next]');
    bridge.answer = {
      status: 409,
      body: { error: { code: 'question_changed', message: 'the screen changed' }, step: 1 },
    };
    const reads = gets('/question').length;
    await click(el, '[data-action=question-send]');
    assert.deepEqual(
      [getToasts().at(-1)!.title, gets('/question').length, step(el), card(el)!.querySelector('[data-sent]')],
      ['Question changed', reads + 1, '1', null],
    );
  });

  it('Chat about this sends its words to the worker, not the Desk, declining the questions', async () => {
    await click(el, '[data-action=question-chat]');
    await type(el, 'Wait for #12');
    assert.equal(card(el)!.querySelector('[data-action=question-chat-send]')!.textContent, 'Send to w-6');
    await click(el, '[data-action=question-chat-send]');
    assert.deepEqual(posts(), [['/api/panes/p6/answer', { id: 'toolu_1', chat: 'Wait for #12' }]]);
  });
});

describe("a question card read off its worker's screen", () => {
  let el: HTMLElement;
  beforeEach(async () => {
    vi.useFakeTimers();
    bridge.screens.p6 = PERMISSION;
    bridge.questions.p6 = { id: '' };
    el = await asking();
  });

  it('reads the screen once a second look finds no question either', async () => {
    assert.deepEqual(gets('/read?'), []);
    await look();
    assert.deepEqual([gets('/question'), gets('/read?')], [['p6', 'p6'], ['p6']]);
  });

  describe('a permission', () => {
    beforeEach(look);

    it('is open, with every answer', () => {
      assert.deepEqual(options(el), ['Yes', 'Yes, and always allow pnpm test', 'No']);
      assert.match(card(el)!.textContent!, /^w-6asks for permission/);
    });

    it('sends its No with the words for the worker', async () => {
      await click(el, '[data-answer="3"]');
      await type(el, 'Run only the unit tests');
      await click(el, '[data-action=question-no]');
      assert.deepEqual(posts(), [
        ['/api/panes/p6/answer', { prompt: promptIdentity(PERMISSION), press: '3', text: 'Run only the unit tests' }],
      ]);
      assert.equal(card(el)!.querySelector('[data-sent]')!.textContent, '✓ You answered No');
    });
  });
});

// its row's Answer…: nav.ts's answerAgent sends the card an `answer` event
describe("a question card's answer event", () => {
  let el: HTMLElement;
  let unpins: number;
  let mouse: (on: boolean) => Promise<void>;
  const answerEvent = () => fire(() => card(el)!.dispatchEvent(new Event('answer')));
  beforeEach(async () => {
    mouse = fakeMedia(DESKTOP_QUERY, false);
    el = await asking([line('earlier'), BLOCKED]);
    unpins = 0;
    el.addEventListener('unpin', () => unpins++, true);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    el.getBoundingClientRect = () => ({ top: 50 }) as DOMRect;
    card(el)!.getBoundingClientRect = () => ({ top: 350 }) as DOMRect;
    await answerEvent();
  });

  it("opens the card, its top at the chat's, and unpins the chat", () =>
    assert.deepEqual([!!card(el)!.querySelector('[data-card-head]'), unpins, el.scrollTop], [true, 1, 300]));

  it('marks it for HIGHLIGHT_MS', async () => {
    assert.equal(card(el)!.dataset.highlight, '');
    await act(async () => {
      vi.advanceTimersByTime(HIGHLIGHT_MS - 1);
    });
    assert.equal(card(el)!.dataset.highlight, '');
    await act(async () => {
      vi.advanceTimersByTime(1);
    });
    assert.equal(card(el)!.dataset.highlight, undefined);
  });

  it('leaves the focus alone on a phone, where its keyboard would come up', () =>
    assert.ok(!card(el)!.contains(document.activeElement)));

  it("on an open card with a mouse, brings its top back to the chat's and focuses its first option", async () => {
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
    assert.deepEqual([atEnd(el), card(el)!.dataset.chatPrompt], [true, 'w-6']);
  });

  it('stays there when its notice comes later', async () => {
    await asking([line('hello')], DESK);
    const later = await chat([line('hello'), BLOCKED, line('more')], DESK);
    assert.deepEqual([atEnd(later), later.querySelectorAll('[data-question-card]').length], [true, 1]);
  });

  it('is not drawn in a chat with no Desk name', async () => {
    bridge.questions.p6 = ASK;
    setAppState(p6('blocked', true));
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
    const noticeAgain = async (): Promise<void> => {
      await act(async () => lastLog.reset([line('hello again'), BLOCKED]));
      await flush();
    };

    it('is at the end of the empty chat, open as it was', () =>
      assert.ok(atEnd(el) && card(el)!.querySelector('[data-card-head]') !== null));

    it('stays at the end when its notice comes back', async () => {
      await noticeAgain();
      assert.deepEqual([atEnd(el), el.querySelectorAll('[data-question-card]').length], [true, 1]);
    });

    it("sits under its notice again at its worker's next wait", async () => {
      await noticeAgain();
      await act(async () => setAppState(p6('working', true)));
      await act(async () => setAppState(p6('blocked', true)));
      await flush();
      assert.equal(notice(el), '[yoicks] w-6: working → blocked');
    });
  });
});

describe("a PC's numbers on a card (chat/post-keys.ts)", () => {
  let el: HTMLElement;
  /** `key` pressed where the focus is; whether something took it. */
  const press = async (key: string): Promise<boolean> => {
    const e = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
    await fire(() => (document.activeElement ?? document.body).dispatchEvent(e));
    await flush();
    return e.defaultPrevented;
  };
  const ticked = (): string[] =>
    [...card(el)!.querySelectorAll('.ask-opt-sent .ask-opt-label')].map((e) => e.textContent!);
  beforeEach(() => fakeMedia(DESKTOP_QUERY, true)(true));

  describe('on its question', () => {
    beforeEach(async () => {
      el = await asking();
    });

    it('pick in an open card as a tap: a single choice goes on, a multiSelect is ticked and stays, Type something and Chat about this never', async () => {
      assert.equal(await press('1'), false, 'closed: nothing');
      await open(el);
      assert.equal(await press('2'), true);
      assert.equal(step(el), '1', 'docs, then on');
      await press('3');
      await press('1');
      await press('3');
      assert.deepEqual([step(el), ticked()], ['1', ['Fields']], 'ticked and unticked, never sent');
      assert.equal(await press('4'), false, 'Type something');
      assert.equal(await press('5'), false, 'Chat about this');
      assert.ok(card(el)!.querySelector('textarea') === null && posts().length === 0);
      (document.activeElement as HTMLElement).blur(); // the focus lost: the open card all the same
      await press('2');
      assert.deepEqual(ticked(), ['Fields', 'Errors']);
    });

    it("leave it alone under an agent's drawer", async () => {
      await open(el);
      location.hash = '#/pane/p6';
      assert.equal(await press('1'), false);
      assert.equal(step(el), '0');
    });
  });

  it('leave a prompt read off a screen (a permission) alone: a digit there answers at once', async () => {
    vi.useFakeTimers();
    bridge.screens.p6 = PERMISSION;
    bridge.questions.p6 = { id: '' };
    el = await asking();
    await look();
    card(el)!.querySelector<HTMLElement>('.ask-opt')!.focus();
    assert.equal(await press('1'), false);
    assert.deepEqual(posts(), []);
  });
});
