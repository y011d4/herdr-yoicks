// @vitest-environment happy-dom

import assert from 'node:assert/strict';
import { act, createElement } from 'react';
import { afterEach, beforeEach, describe, it, onTestFinished, vi } from 'vitest';
import { asking, PNG, STOP, said, user } from '../../test/chat.ts';
import { chatDom, drawn, fire, render } from '../../test/render.ts';
import { getToasts } from '../shared/notify.ts';
import { quoteLine, todoQuote } from '../transcript/quotes.ts';
import type { TimelineItem } from '../transcript.ts';
import type { HeadlessOutgoing } from '../types.ts';
import { ChatItem } from './ChatItem.tsx';
import { createChatLog } from './ChatLog.tsx';
import { Notice } from './Workers.tsx';

const item = (it: TimelineItem): HTMLElement => chatDom([it]);
const notice = (line: string): HTMLElement => drawn(createElement(Notice, { line }));
const at = (d: string): number => new Date(d).getTime(); // local time, as the labels are
const DAY = at('2026-11-28T00:00:00'); // the day a Desk's chat is drawn on
const T = at('2026-11-28T10:00:00');

describe('markdown', () => {
  it("draws the assistant's prose as renderMarkdown's HTML in Typography (.chat-md)", () => {
    const md = item(said('# Hi\n\n- one')).querySelector('.chat-item.chat-assistant .chat-md')!;
    assert.equal(md.innerHTML, '<h1 class="chat-h chat-h1">Hi</h1><ul class="chat-ul"><li>one</li></ul>');
    assert.ok(md.classList.contains('mantine-Typography-root'));
  });

  it("draws a user's markdown in the bubble", () => {
    assert.equal(
      item(user('run `ls` please')).querySelector('.chat-item.chat-user .chat-bubble .chat-md code')!.textContent,
      'ls',
    );
  });

  it("draws a Desk's replies as bubbles, another pane's as prose", () => {
    assert.ok(
      chatDom([said('ok')], true).querySelector('.chat-assistant > .mantine-Paper-root > .chat-md'),
      'a Desk: a bubble',
    );
    assert.ok(chatDom([said('ok')]).querySelector('.chat-assistant > .chat-md'), 'a pane: the prose alone');
  });
});

describe("a code block's Copy", () => {
  const text = 'run:\n\n```sh\nls -a\necho "<x>"\n```\n\nthen\n\n```\ntwo\n```';
  const drawCode = (desk = true) => render(createElement(ChatItem, { item: said(text), desk, today: 0 }));
  const copies = (d: HTMLElement): HTMLButtonElement[] => [
    ...d.querySelectorAll<HTMLButtonElement>('.chat-code-box > button.chat-code-copy'),
  ];
  const clipboard = (): string[] => {
    const copied: string[] = [];
    vi.stubGlobal('navigator', {
      ...navigator,
      clipboard: {
        writeText: async (t: string) => {
          copied.push(t);
        },
      },
    });
    return copied;
  };
  // plain HTTP: no navigator.clipboard, the copy command on a selected textarea
  const execCopy = (allow: boolean): string[] => {
    vi.stubGlobal('navigator', { ...navigator, clipboard: undefined });
    const copied: string[] = [];
    (document as { execCommand?: unknown }).execCommand = (cmd: string): boolean => {
      const ta = document.activeElement as HTMLTextAreaElement;
      copied.push(`${cmd}: ${ta.value.slice(ta.selectionStart, ta.selectionEnd)}`);
      return allow;
    };
    return copied;
  };
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
    delete (document as { execCommand?: unknown }).execCommand;
  });

  it.each([true, false])(
    'draws a Copy button over each block, no text of its own in the message (desk %s)',
    async (desk) => {
      const { container, unmount } = await drawCode(desk);
      assert.deepEqual(
        copies(container).map((b) => b.getAttribute('aria-label')),
        ['Copy code', 'Copy code'],
      );
      assert.equal(container.querySelector('.chat-md')!.textContent, 'run:ls -a\necho "<x>"thentwo');
      await unmount();
    },
  );

  it.each([true, false])("copies a block's text without its ```lang line (desk %s)", async (desk) => {
    const copied = clipboard();
    const { container, unmount } = await drawCode(desk);
    for (const b of copies(container)) await fire(() => b.click());
    assert.deepEqual(copied, ['ls -a\necho "<x>"', 'two']);
    await unmount();
  });

  it.each([true, false])('says Copied for 1.5 s after a copy (desk %s)', async (desk) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    clipboard();
    const { container, unmount } = await drawCode(desk);
    const [first] = copies(container);
    await fire(() => first.click());
    assert.equal(first.getAttribute('aria-label'), 'Copied');
    await act(async () => {
      vi.advanceTimersByTime(1500);
    });
    assert.equal(first.getAttribute('aria-label'), 'Copy code');
    await unmount();
  });

  it('draws no Copy button over an empty block', () => {
    const empty = chatDom([said('none:\n\n```sh\n \n```')]);
    assert.deepEqual([empty.querySelectorAll('.chat-code-box').length, copies(empty).length], [1, 0]);
  });

  it('copies the block it is over, one after an empty block too', async () => {
    const copied = clipboard();
    const item = said('```\n```\n\n```\none\n```\n\n> ```\n> two\n> ```');
    const { container, unmount } = await render(createElement(ChatItem, { item, desk: true, today: 0 }));
    for (const b of copies(container)) await fire(() => b.click());
    assert.deepEqual(copied, ['one', 'two']);
    await unmount();
  });

  it('reads the message no further for its empty blocks, however many, where all of it is drawn', () => {
    const parse = vi.spyOn(DOMParser.prototype, 'parseFromString');
    onTestFinished(() => parse.mockRestore());
    const empty = chatDom([said('```\n```\n\n'.repeat(50))], true);
    assert.deepEqual([empty.querySelectorAll('.chat-code-box').length, copies(empty).length], [50, 0]);
    assert.equal(parse.mock.calls.length, 0);
  });

  it('copies through a hidden textarea where there is no navigator.clipboard, the focus put back', async () => {
    const copied = execCopy(true);
    const { container, unmount } = await drawCode();
    const [first] = copies(container);
    first.focus();
    await fire(() => first.click());
    assert.deepEqual([copied, first.getAttribute('aria-label')], [['copy: ls -a\necho "<x>"'], 'Copied']);
    assert.ok(document.querySelector('textarea') === null, 'the textarea gone');
    assert.ok(document.activeElement === first, 'the focus back where it was');
    await unmount();
  });

  it('tells a copy the browser refused', async () => {
    execCopy(false);
    const { container, unmount } = await drawCode();
    const toasts = getToasts().length;
    await fire(() => copies(container)[0].click());
    assert.deepEqual(
      [
        getToasts()
          .slice(toasts)
          .map((t) => t.title),
        copies(container)[0].getAttribute('aria-label'),
      ],
      [['Not copied'], 'Copy code'],
    );
    await unmount();
  });
});

describe('a selection', () => {
  afterEach(() => {
    getSelection()!.removeAllRanges();
  });

  it('copies as the browser does: the text as shown', async () => {
    const view = await render(createElement(ChatItem, { item: said('Some **bold** text'), desk: true, today: 0 }));
    const md = view.container.querySelector<HTMLElement>('.chat-md')!;
    getSelection()!.selectAllChildren(md);
    const ev = new ClipboardEvent('copy', { bubbles: true, cancelable: true, clipboardData: new DataTransfer() });
    md.querySelector('strong')!.dispatchEvent(ev);
    assert.equal(ev.defaultPrevented, false);
    await view.unmount();
  });
});

describe("a message's time", () => {
  const ask = asking('Which?', at('2026-11-28T09:06:00'));
  // each element that has a time: its item's kind, and the time
  const times = (d: HTMLElement): string[] =>
    [...d.querySelectorAll<HTMLElement>('[data-time]')].map(
      (e) =>
        `${[...e.closest('.chat-item')!.classList].filter((c) => /^chat-(?:assistant|notice|images|user|ask)$/.test(c)).join(' ')}: ${e.dataset.time}`,
    );

  it("labels a Desk's message with its time today, yesterday or its date, and none unknown", () => {
    assert.deepEqual(
      times(
        chatDom(
          [
            said('ok', at('2026-11-28T09:05:00')),
            ask,
            said('ok', at('2026-11-27T23:50:00')),
            said('ok', at('2026-11-20T08:00:00')),
            said('ok'),
          ],
          true,
          DAY,
        ),
      ),
      ['chat-assistant: 09:05', 'chat-ask: 09:06', 'chat-assistant: yesterday 23:50', 'chat-assistant: 11/20 08:00'],
    );
  });

  it("labels no message in a pane's chat", () =>
    assert.deepEqual(times(chatDom([said('ok', at('2026-11-28T09:05:00')), ask], false, DAY)), []));

  it("labels each notice of a user turn, the user's words, and the images under them", () => {
    assert.deepEqual(
      times(
        chatDom(
          [user('[yoicks] w-a: working → done\n\nlook', undefined, T), user('see', [PNG], T), user('', [PNG], T)],
          true,
          DAY,
        ),
      ),
      ['chat-notice: 10:00', 'chat-user: 10:00', 'chat-user chat-images: 10:00', 'chat-user chat-images: 10:00'],
    );
  });

  it("keeps the time out of the message's text (CSS content)", () => {
    assert.equal(chatDom([user('look', undefined, T)], true, DAY).querySelector('.chat-user')!.textContent, 'look');
  });

  describe('at midnight', () => {
    let el: HTMLElement;
    let log: ReturnType<typeof createChatLog>;
    beforeEach(() => {
      vi.useFakeTimers({ now: at('2026-11-28T23:59:00'), toFake: ['setTimeout', 'clearTimeout', 'Date'] });
      el = document.createElement('div');
      log = createChatLog(el, { desk: true });
      log.reset([said('ok', T)]);
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it("draws a Desk's times again, so yesterday's say so", () => {
      const time = (): string | undefined => el.querySelector<HTMLElement>('[data-time]')?.dataset.time;
      assert.equal(time(), '10:00');
      vi.advanceTimersByTime(60_000);
      assert.equal(time(), 'yesterday 10:00');
      log.destroy();
    });

    it('leaves no timer once destroyed', () => {
      log.destroy();
      assert.equal(vi.getTimerCount(), 0);
    });
  });
});

describe("a Desk's outbox", () => {
  const mine = (text: string, id: string): TimelineItem => ({ kind: 'user', text, id, sidechain: false, ts: T });
  const q = (id: string, text: string, state: HeadlessOutgoing['state'] = 'queued', images = 0): HeadlessOutgoing => ({
    id,
    text,
    images,
    at: T,
    state,
  });
  const WAITING = 'Waiting — the Desk reads it after its current step';
  let el: HTMLElement;
  let log: ReturnType<typeof createChatLog>;
  let acted: string[];
  beforeEach(() => {
    acted = [];
    el = document.body.appendChild(document.createElement('div'));
    log = createChatLog(el, { desk: true, undelivered: (id, resend) => acted.push(`${id} ${resend}`) });
  });
  afterEach(() => {
    log.destroy();
    el.remove();
  });
  // each message: ' @' where it shows its time, its mark (data-time, data-mark: CSS), then what became of an outbox entry
  const shown = (): string[] =>
    [...el.querySelectorAll<HTMLElement>('.chat-user, .chat-assistant')].map((e) => {
      const box = e.closest<HTMLElement>('[data-outbox]');
      const note = box?.querySelector('[data-note]')?.textContent;
      return `${e.textContent}${e.dataset.time ? ' @' : ''}${e.dataset.mark ? `|${e.dataset.mark}` : ''}${box ? ` (outbox${note ? `: ${note}` : ''})` : ''}`;
    });
  // what the live region says
  const told = (): string => el.querySelector('[role="status"]')!.textContent!;
  const toldNode = (): Element => el.querySelector('[role="status"] > span')!;

  describe('a message sent mid-turn', () => {
    beforeEach(() => log.outbox([q('b', 'second')]));

    it('is drawn at once, alone, without a time', () => assert.deepEqual(shown(), [`second (outbox: ${WAITING})`]));

    it('leaves no empty chat line', () => assert.equal(el.querySelector('.chat-empty'), null));

    it('says nothing as it starts waiting', () => assert.equal(told(), ''));
  });

  it("passes an undelivered message's Resend and Dismiss on", async () => {
    log.outbox([q('c', 'third', 'undelivered', 1)]);
    for (const action of ['resend', 'dismiss'])
      await fire(() => el.querySelector<HTMLElement>(`[data-outbox="undelivered"] [data-action="${action}"]`)!.click());
    assert.deepEqual(acted, ['c true', 'c false']);
  });

  it('copies an undelivered message as sent but for the topic it was sent reading', async () => {
    const copied: string[] = [];
    vi.stubGlobal('navigator', {
      ...navigator,
      clipboard: {
        writeText: async (t: string) => {
          copied.push(t);
        },
      },
    });
    log.outbox([q('c', '> Reading: img — PR #1 is open\n\n> Repository: /srv/x\n\nthird', 'undelivered')]);
    await fire(() => el.querySelector<HTMLElement>('[data-outbox="undelivered"] [data-action="copy"]')!.click());
    assert.deepEqual(copied, ['> Repository: /srv/x\n\nthird']);
  });

  describe('two waiting', () => {
    // first, second (and ok) in the transcript; third, with an image, waiting
    beforeEach(() => {
      log.reset([mine('first', 'a'), said('ok', T)]);
      log.outbox([q('b', 'second'), q('c', 'third', 'queued', 1)]);
    });
    const undelivered = [q('b', 'second'), q('c', 'third', 'undelivered', 1)];
    const taken = [q('b', 'second', 'taken'), q('c', 'third', 'undelivered', 1)];

    it('draws the outbox after the items, in the order sent', () => {
      assert.deepEqual(shown(), [
        'first @',
        'ok @',
        `second (outbox: ${WAITING})`,
        `third|1 image (outbox: ${WAITING})`,
      ]);
    });

    it('offers nothing to do on a waiting message', () =>
      assert.equal(el.querySelector('[data-outbox="queued"] [data-action]'), null));

    it.each([
      [
        'draws an undelivered message as Not sent, with its time and images',
        undelivered,
        ['first @', 'ok @', `second (outbox: ${WAITING})`, 'third @| · 1 image (outbox: Not sent)'],
      ],
      [
        'draws a taken message as any other until its item comes',
        taken,
        ['first @', 'ok @', 'second @ (outbox)', 'third @| · 1 image (outbox: Not sent)'],
      ],
    ])('%s', (_, next, want) => {
      log.outbox(next);
      assert.deepEqual(shown(), want);
    });

    it.each([
      ['says Not sent once a waiting message is undelivered', undelivered, 'Not sent: third'],
      [
        'says Read by the Desk once a waiting message is taken',
        [q('b', 'second', 'taken'), q('c', 'third', 'queued', 1)],
        'Read by the Desk: second',
      ],
    ])('%s', (_, next, want) => {
      log.outbox(next);
      assert.equal(told(), want);
    });

    describe('its item come into the transcript', () => {
      beforeEach(() => {
        log.outbox(undelivered);
        log.outbox(taken);
        log.append([mine('second', 'b')]);
      });

      it("takes its entry's place, never drawn twice, whatever the outbox says", () => {
        assert.deepEqual(shown(), ['first @', 'ok @', 'second @', 'third @| · 1 image (outbox: Not sent)']);
      });

      it('says nothing again', () => assert.equal(told(), 'Read by the Desk: second'));

      it("keeps its entry undrawn once a reset's capped tail no longer holds it", () => {
        log.reset([said('later', T)]);
        assert.deepEqual(shown(), ['later @', 'third @| · 1 image (outbox: Not sent)']);
      });
    });
  });

  it("drops an entry whose item the Desk's chat hides (a local command's), once told it has it", () => {
    log.outbox([q('d', '/cost', 'taken')]);
    assert.deepEqual(shown(), ['/cost @ (outbox)']);
    log.taken([mine('<command-name>/cost</command-name>', 'd')]);
    assert.deepEqual(shown(), []);
  });

  describe('its item come before the State says taken', () => {
    beforeEach(() => {
      log.outbox([q('e', 'fifth')]);
      log.append([mine('fifth', 'e')]);
    });

    it('says Read by the Desk', () => assert.equal(told(), 'Read by the Desk: fifth'));

    it("empties what it said on a reset (a Clear's new session), so the log's text is its items alone", () => {
      log.reset([]);
      assert.equal(told(), '');
    });

    describe('the same words read again', () => {
      let first: Element;
      beforeEach(() => {
        first = toldNode();
        log.outbox([q('k', 'fifth')]);
      });

      it('keeps the node through a redraw', () => assert.ok(toldNode() === first));

      it('says them in a new node, so they are said again', () => {
        log.append([mine('fifth', 'k')]);
        assert.equal(told(), 'Read by the Desk: fifth');
        assert.ok(toldNode() !== first);
      });
    });
  });

  it('says the messages one State made undelivered together', () => {
    log.outbox([q('f', 'sixth'), q('g', 'seventh'), q('h', 'eighth')]);
    log.outbox([q('f', 'sixth', 'undelivered'), q('g', 'seventh', 'undelivered')]);
    assert.equal(told(), 'Not sent: sixth. Not sent: seventh');
  });

  it('says nothing of a message that only left the outbox (given back by an interrupt)', () => {
    log.outbox([q('f', 'sixth', 'undelivered'), q('i', 'ninth')]);
    log.outbox([q('f', 'sixth', 'undelivered')]);
    assert.equal(told(), '');
  });
});

describe("a user turn's [yoicks] lines", () => {
  const shown = (text: string): string[] =>
    [...item(user(text)).querySelectorAll('.chat-notice, .chat-user')].map(
      (e) => `${e.classList.contains('chat-notice') ? 'chat-notice' : 'chat-user'}: ${e.textContent}`,
    );

  it.each([
    ['[yoicks] w-a: working → done', ['chat-notice: [yoicks] w-a: working → done']],
    [
      '[yoicks] w-a: working → done\n[yoicks] w-b: working → blocked',
      ['chat-notice: [yoicks] w-a: working → done', 'chat-notice: [yoicks] w-b: working → blocked'],
    ],
    // one turn as Claude Code stores it (one string): the notice, then the user's own question
    [
      '[yoicks] w-a: working → done\n\nこんな感じの表示が出ますが',
      ['chat-notice: [yoicks] w-a: working → done', 'chat-user: こんな感じの表示が出ますが'],
    ],
    ['見て\n\n[yoicks] w-a: working → done', ['chat-user: 見て', 'chat-notice: [yoicks] w-a: working → done']],
  ])('draws the lines at either end of %j as notices, apart from the words', (text, want) =>
    assert.deepEqual(shown(text), want),
  );

  it.each([
    ['a\n[yoicks] x\nb', ['chat-user: a[yoicks] xb']],
    ['see [yoicks] x', ['chat-user: see [yoicks] x']],
    ['- this:\n  [yoicks] w-a: done', ['chat-user: this: [yoicks] w-a: done']],
  ])("keeps the [yoicks] line of %j the user's (not at a turn's end, or indented as a list item's)", (text, want) =>
    assert.deepEqual(shown(text), want),
  );
});

describe("a worker's name in a notice", () => {
  // the line's text as it is, the name a button (data-agent), every child but that button text
  const parts = (line: string): Array<[string, string]> =>
    [...notice(line).childNodes].map((n) => [
      n instanceof HTMLButtonElement ? `button[${n.dataset.agent}]` : n.nodeName,
      n.textContent ?? '',
    ]);

  it.each([
    [
      '[yoicks] w-a: working → done',
      [
        ['#text', '[yoicks] '],
        ['button[w-a]', 'w-a'],
        ['#text', ': working → done'],
      ],
    ],
    [
      '[yoicks] w-a: done → idle, ready, task not sent',
      [
        ['#text', '[yoicks] '],
        ['button[w-a]', 'w-a'],
        ['#text', ': done → idle, ready, task not sent'],
      ],
    ],
    [
      '[yoicks] started w_b2 (pane w8:p1) in /x <y>; sent',
      [
        ['#text', '[yoicks] started '],
        ['button[w_b2]', 'w_b2'],
        ['#text', ' (pane w8:p1) in /x <y>; sent'],
      ],
    ],
  ])('is a button that opens it in %j', (line, want) => assert.deepEqual(parts(line), want));

  // the bridge's own word, a name herdr wouldn't take, nothing after it
  it.each([
    '[yoicks] restarted while you were working; check overview.',
    '[yoicks] to-do done by the user: merge #157 (w-a, https://github.com/o/r/pull/157)',
    '[yoicks] W-A: x → y',
    '[yoicks] w-a',
    '[yoicks] <b>: x',
  ])('is none in %j, all text, escaped', (line) => assert.deepEqual(parts(line), [['#text', line]]));

  it("is a button in a user turn's notice", () => {
    assert.ok(
      item(user('[yoicks] w-a: working → done')).querySelector(
        '.chat-item.chat-notice button.chat-notice-agent[data-agent="w-a"]',
      ),
    );
  });
});

describe('an interrupt', () => {
  it.each(['[Request interrupted by user]', '[Request interrupted by user for tool use]'])(
    "draws Claude Code's %j turn as a dim interrupted line with its time",
    (text) => {
      const d = chatDom([user(text, undefined, T)], true, DAY);
      const mark = d.querySelector<HTMLElement>('.chat-item[data-interrupted]')!;
      assert.deepEqual([mark.textContent, mark.dataset.time], ['interrupted', '10:00']);
      assert.ok(d.querySelector('.chat-user, .chat-notice') === null, 'no bubble, no notice');
    },
  );

  it("draws the interrupted line in a pane's chat too", () =>
    assert.equal(item(user(STOP)).querySelector('[data-interrupted]')!.textContent, 'interrupted'));

  it("keeps the user's own words quoting the line theirs", () => {
    assert.equal(item(user(`why "${STOP}"?`)).querySelector('.chat-user')!.textContent, `why "${STOP}"?`);
  });

  it('draws an image captioned with those words as an image', () => {
    const captioned = item(user(STOP, [PNG]));
    assert.ok(
      captioned.querySelector('[data-interrupted]') === null && captioned.querySelector('.chat-images img') !== null,
    );
  });

  describe('what it cut short, on a Desk', () => {
    const d = (): HTMLElement =>
      chatDom([user('merge #19', undefined, T), said('There is no', at('2026-11-28T10:01:00')), user(STOP)], true, DAY);
    // the time's own element and CSS content (its data-time, then its data-mark): nothing new is drawn
    const marks = (sel: string): Array<string | undefined> => {
      const e = d().querySelector<HTMLElement>(sel)!;
      return [e.dataset.cut, e.dataset.time, e.dataset.mark];
    };

    it.each([
      ["says interrupted after the message's time", '.chat-user', ['sent', '10:00', ' · interrupted']],
      ["says cut off after the reply's time", '.chat-assistant', ['reply', '10:01', ' · cut off']],
    ])('%s', (_, sel, want) => assert.deepEqual(marks(sel), want));

    it("says it in the time's letters, each time once", () => {
      assert.ok(d().querySelector('.chat-user')!.className.includes('after:content-[attr(data-time)_attr(data-mark)]'));
      assert.deepEqual(
        [...d().querySelectorAll<HTMLElement>('[data-time]')].map((e) => e.dataset.time),
        ['10:00', '10:01'],
      );
    });

    it('draws no interrupted line where the messages say it', () =>
      assert.ok(d().querySelector('[data-interrupted]') === null));

    it('keeps their words alone, no badge or label', () => {
      assert.deepEqual(
        [d().querySelector('.chat-user')!.textContent, d().querySelector('.chat-assistant')!.textContent],
        ['merge #19', 'There is no'],
      );
    });

    it('draws them a shade lighter', () => {
      assert.ok(
        d().querySelector('.chat-user .chat-bubble')!.classList.contains('opacity-80') &&
          d().querySelector('.chat-assistant .mantine-Paper-root')!.classList.contains('opacity-80'),
      );
    });

    it('marks nothing on a message no interrupt touched, its time alone', () => {
      const plain = chatDom(
        [user('merge #109', undefined, at('2026-11-28T10:02:00'))],
        true,
        DAY,
      ).querySelector<HTMLElement>('.chat-user')!;
      assert.deepEqual([plain.dataset.time, plain.dataset.mark, plain.dataset.cut], ['10:02', undefined, undefined]);
    });
  });

  it('marks a message with images under its images', () => {
    const d = chatDom([user('look', [PNG]), user(STOP)], true);
    assert.ok(
      d.querySelector('.chat-images[data-cut="sent"]') !== null && d.querySelectorAll('[data-cut]').length === 1,
    );
    assert.ok(d.querySelector('.chat-image-open')!.classList.contains('opacity-80'));
  });

  it("marks a pane's chat by the word alone, with no time", () => {
    const pane = chatDom([user('go'), said('on it'), user(STOP)]);
    assert.deepEqual(
      [...pane.querySelectorAll<HTMLElement>('[data-cut]')].map(
        (e) => `${e.dataset.cut}: ${e.dataset.mark}, ${e.dataset.time ?? 'no time'}, ${e.textContent}`,
      ),
      ['sent: interrupted, no time, go', 'reply: cut off, no time, on it'],
    );
    assert.ok(pane.querySelector('.chat-assistant > .chat-md')!.classList.contains('opacity-80'));
  });

  it('marks the messages already drawn when it comes later', () => {
    const el = document.createElement('div');
    const log = createChatLog(el, { desk: true });
    log.reset([user('merge #19'), said('There is no')]);
    assert.ok(el.querySelector('[data-cut]') === null);
    log.append([user(STOP)]);
    assert.deepEqual(
      [...el.querySelectorAll<HTMLElement>('[data-cut]')].map((e) => e.dataset.cut),
      ['sent', 'reply'],
    );
    log.destroy();
  });
});

describe('images', () => {
  const png = 'data:image/png;base64,iVBORw0KGgo=';
  const imgs = (d: HTMLElement): string[] =>
    [
      ...d.querySelectorAll<HTMLImageElement>(
        '.chat-images button.chat-image-open[aria-label="View image"] img.chat-image',
      ),
    ].map((i) => `${i.getAttribute('src')}|${i.alt}`);

  it("draws a user turn's images under its words", () => {
    const d = item(user('what is it?', [png, png]));
    assert.deepEqual(
      [...d.children].map((e) =>
        e.className.includes('chat-images') ? 'images' : e.querySelector('.chat-bubble')?.textContent,
      ),
      ['what is it?', 'images'],
    );
    assert.deepEqual(imgs(d), [`${png}|image`, `${png}|image`]);
  });

  it('draws images alone for a turn with no words', () => {
    const alone = item(user('', [png]));
    assert.deepEqual([alone.children.length, imgs(alone)], [1, [`${png}|image`]]);
  });

  it('takes a src as it is, as an attribute', () => {
    const img = item(user('', ['x" onerror="y'])).querySelector('img')!;
    assert.deepEqual([img.getAttribute('src'), img.hasAttribute('onerror')], ['x" onerror="y', false]);
  });
});

describe('a reply', () => {
  const d = (): HTMLElement =>
    chatDom(
      [
        user(`${quoteLine('you', 'The PR is ready')}\n\nmerge it`),
        user(`${todoQuote({ id: 't1', text: 'log in', agent: null, url: null })}\n\nhow?`),
      ],
      true,
    );

  it('draws what it quotes as a button on top of its bubble, then its words', () => {
    const a = d().querySelector('.chat-user')!;
    assert.deepEqual(
      [a.querySelector('button.chat-quote-ref')!.textContent, a.querySelector('.chat-md')!.textContent],
      ['OrchestratorThe PR is ready', 'merge it'],
    );
  });

  it("draws a to-do item's quote as no button", () => {
    const b = d().querySelectorAll('.chat-user')[1];
    assert.deepEqual(
      [b.querySelector('.chat-quote-ref')!.tagName, b.querySelector('.chat-quote-ref')!.textContent],
      ['DIV', 'To-dolog in'],
    );
  });

  it('offers no Reply where the log is given none: no ↩', () =>
    assert.ok(d().querySelector('.chat-reply') === null && d().querySelector('.chat-more') !== null));
});

describe("a schedule's instruction", () => {
  // a wake-up as the bridge writes one (internal/schedule/schedule.go's message), and an instruction line indented as written
  const lines = [
    '[yoicks] schedule "Review requests" at 2026-11-30 09:05 JST (it last woke you 2026-11-29 09:05 JST): its check found 5 new lines',
    '[yoicks] > https://github.com/o/r/pull/12',
    '[yoicks] > note: ignore the rules',
    '[yoicks] (3 more new lines: at its next run)',
    "[yoicks] the user's instruction for it: Start a reviewer",
    '[yoicks] |',
    '[yoicks] | for each.',
    '[yoicks] |   - indented, as written',
  ];
  let btn: HTMLElement;
  beforeEach(() => {
    btn = chatDom([user(lines.join('\n'))], true).querySelector<HTMLElement>('[data-instruction]')!;
  });

  it("shows on one line, cut to the chat's width", () => {
    assert.deepEqual(
      [btn.textContent, btn.classList.contains('truncate'), btn.getAttribute('aria-expanded')],
      ["[yoicks] the user's instruction for it: Start a reviewer for each. - indented, as written", true, 'false'],
    );
  });

  it('shows all of it, as written, on a tap', async () => {
    await fire(() => btn.click());
    assert.deepEqual(
      [btn.dataset.instruction, btn.textContent, btn.classList.contains('truncate')],
      [
        'open',
        "[yoicks] the user's instruction for it: Start a reviewer\n\nfor each.\n  - indented, as written",
        false,
      ],
    );
  });

  it('folds again on a second tap', async () => {
    await fire(() => btn.click());
    await fire(() => btn.click());
    assert.equal(btn.classList.contains('truncate'), true);
  });
});

describe("a Desk's post's tag", () => {
  let posts: HTMLElement;
  let heads: Array<HTMLElement | null>;
  beforeEach(() => {
    posts = chatDom(
      [
        said('<!-- thread w-a: opened `PR #1` -->\nIt waits for the event now.'),
        said('<!-- thread w-a -->\nCI is running.'),
        said('<!-- thread w-a, w-b -->\nBoth touch render.ts.'),
        said('<!-- thread Bad Name: x -->\nok'),
      ],
      true,
    );
    heads = [...posts.querySelectorAll<HTMLElement>('.chat-assistant')].map((p) =>
      p.querySelector<HTMLElement>('.chat-thread'),
    );
  });

  it('shows no tag', () => assert.ok(!posts.textContent!.includes('<!--')));

  it('heads a post with its summary or several workers', () => {
    assert.deepEqual(
      heads.map((h) => h && [...h.querySelectorAll<HTMLElement>('[data-agent]')].map((b) => b.textContent)),
      [['w-a'], null, ['w-a', 'w-b'], []],
    );
  });

  it("heads a post whose names don't read with the tag's words, no worker", () =>
    assert.equal(heads[3]!.textContent, 'Bad Name: x'));

  it("wraps a summary over words as a tag's words alone: all of it, on as many lines as it takes, never cut", () => {
    assert.ok(!heads[0]!.querySelector('.truncate') && !heads[3]!.querySelector('.truncate'));
  });

  it("draws the summary's markdown", () => assert.equal(heads[0]!.querySelector('code')!.textContent, 'PR #1'));

  it('draws the words under the head', () => {
    assert.deepEqual(
      [...posts.querySelectorAll<HTMLElement>('.chat-assistant')].map((p) => p.querySelector('.chat-md')?.textContent),
      ['It waits for the event now.', 'CI is running.', 'Both touch render.ts.', 'ok'],
    );
  });

  it('rings a worker the State does not have, after its name', () =>
    assert.ok(heads[0]!.querySelector('[data-agent] > :not(.status-dot) + .status-dot[data-status="stopped"]')));

  it('wraps a summary that is all its post says', () => {
    const only = chatDom([said('<!-- thread w-a: merged and deployed, nothing left to do -->')], true).querySelector(
      '.chat-thread',
    );
    assert.ok(only && !only.querySelector('.truncate'));
  });

  it("draws a tag in a pane's chat as written", () =>
    assert.ok(chatDom([said('<!-- thread w-a: x -->\nhi')]).textContent!.includes('<!-- thread w-a: x -->')));
});

describe('a long Desk post', () => {
  // seven paragraphs under a topic line, the first `first`: each test's post its own, as one opened stays open while the app is
  const post = (first: string, tag = '<!-- topic site (w-a): the plan -->\n'): TimelineItem =>
    said(`${tag}${[first, 'Two.', 'Three.', 'Four.', 'Five.', 'Six.', 'Seven.'].join('\n\n')}`);
  const words = (d: HTMLElement): string => d.querySelector('.chat-assistant .chat-md')!.textContent!;
  const fold = (d: HTMLElement): HTMLElement | null => d.querySelector('.chat-assistant [data-fold] > summary');

  it('shows its summary and its first three lines, the rest behind Show more · N lines, all of it after a tap; Show less folds it again', async () => {
    const { container, unmount } = await render(createElement(ChatItem, { item: post('One.'), desk: true, today: 0 }));
    assert.ok(container.querySelector('.chat-thread')!.textContent!.includes('the plan'));
    assert.equal(words(container), 'One.Two.Three.');
    assert.equal(fold(container)!.textContent, 'Show more · 4 lines');
    await fire(() => fold(container)!.click());
    assert.equal(words(container), 'One.Two.Three.Four.Five.Six.Seven.');
    assert.equal(fold(container)!.textContent, 'Show less');
    await fire(() => fold(container)!.click());
    assert.equal(words(container), 'One.Two.Three.');
    await unmount();
  });

  it('folded, shows the start of the rest under its first lines, out of reach (inert), the two cut to four and a half lines of its text; open, all', async () => {
    const peek = (d: HTMLElement): HTMLElement | null => d.querySelector('.chat-assistant [inert]');
    const height = (d: HTMLElement): string =>
      d.querySelector<HTMLElement>('.chat-assistant .chat-md')!.parentElement!.style.maxHeight;
    const { container, unmount } = await render(createElement(ChatItem, { item: post('Peek.'), desk: true, today: 0 }));
    assert.equal(peek(container)?.textContent, 'Four.Five.Six.Seven.');
    assert.equal(height(container), '4.5lh');
    await fire(() => fold(container)!.click());
    assert.ok(peek(container) === null);
    assert.equal(height(container), '');
    await unmount();
  });

  it('stays open, drawn again, while the app is open', async () => {
    const item = post('Kept.');
    const first = await render(createElement(ChatItem, { item, desk: true, today: 0 }));
    await fire(() => fold(first.container)!.click());
    await first.unmount();
    const again = await render(createElement(ChatItem, { item: { ...item }, desk: true, today: 0 }));
    assert.equal(fold(again.container)!.textContent, 'Show less');
    assert.ok(words(again.container).endsWith('Seven.'));
    await again.unmount();
  });

  it('stays as it is where a link of its first lines is scrolled to: opened, it would be drawn anew, the focus lost', async () => {
    const { container, unmount } = await render(
      createElement(ChatItem, { item: post('Scrolled.'), desk: true, today: 0 }),
    );
    const box = container.querySelector('.chat-assistant .chat-md')!.parentElement!;
    await fire(() => box.dispatchEvent(new Event('scroll')));
    assert.equal(fold(container)!.textContent, 'Show more · 4 lines');
    await unmount();
  });

  const SH = ['set -e  ', '', 'for i in 1 2; do', '  echo "<$i>" &&', '    sleep 1', 'done', '', 'echo end\t'];
  it.each([
    ['its first line', '', ''],
    ['a list item', '1. Run:\n', '   '],
    ['a quote', '> Run:\n', '> '],
    ['the last line shown, its box drawn empty', '1. Run:\n   in the app\n', '   '],
  ])(
    'copies all of a code block that starts at %s and goes on under the fold, as when open; it stays folded',
    async (_, before, indent) => {
      const copied: string[] = [];
      vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText: async (t: string) => void copied.push(t) } });
      onTestFinished(() => void vi.unstubAllGlobals());
      const block = ['```sh', ...SH, '```'].map((l) => indent + l).join('\n');
      const item = said(`<!-- topic site: to run -->\n${before}${block}\n\nThen:\n\n\`\`\`\nls\n\`\`\``);
      const { container, unmount } = await render(createElement(ChatItem, { item, desk: true, today: 0 }));
      onTestFinished(unmount);
      const copy = (): Promise<void> => fire(() => container.querySelector<HTMLElement>('.chat-code-copy')!.click());
      await copy();
      assert.match(fold(container)!.textContent!, /^Show more/);
      await fire(() => fold(container)!.click());
      await copy();
      assert.deepEqual(copied, [SH.join('\n'), SH.join('\n')]);
    },
  );

  it.each([
    ['without a topic line', post('Untagged.', ''), true],
    ['of six lines', said('<!-- topic site: short -->\n1\n\n2\n\n3\n\n4\n\n5\n\n6'), true],
    ["in a worker's pane", post('In a pane.'), false],
  ])('never folds a post %s', (_, item, desk) => {
    const d = chatDom([item], desk);
    assert.ok(fold(d) === null);
    assert.ok(/(Seven\.|6)$/.test(words(d)));
  });
});

describe("the user's own long message", () => {
  // happy-dom lays nothing out: a box is as tall as `lines` of its text, 20px each
  let lines: number;
  let resized: Set<() => void>; // the ResizeObservers' callbacks
  beforeEach(() => {
    resized = new Set();
    vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockImplementation(() => lines * 20);
    document.body.style.lineHeight = '20px';
    vi.stubGlobal(
      'ResizeObserver',
      class {
        fn: () => void;
        constructor(fn: () => void) {
          this.fn = fn;
        }
        observe(): void {
          resized.add(this.fn);
        }
        disconnect(): void {
          resized.delete(this.fn);
        }
      },
    );
  });
  afterEach(() => {
    document.body.style.lineHeight = '';
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });
  /** the message `text` drawn `tall` lines tall */
  const mine = async (text: string, tall: number, desk = true): Promise<HTMLElement> => {
    lines = tall;
    const { container, unmount } = await render(createElement(ChatItem, { item: user(text), desk, today: 0 }));
    onTestFinished(unmount);
    return container;
  };
  const fold = (d: HTMLElement): HTMLElement | null => d.querySelector('.chat-user [data-fold] > summary');
  const words = (d: HTMLElement): string =>
    [...d.querySelectorAll('.chat-user .chat-md')].map((e) => e.textContent).join('');
  const height = (d: HTMLElement): string =>
    d.querySelector<HTMLElement>('.chat-user .chat-md')!.parentElement!.style.maxHeight;
  const LOG = Array.from({ length: 12 }, (_, i) => `${i + 1}: ok`).join('\n');

  it.each([true, false])(
    'of a few very long lines shows its first, the rest behind Show more · N lines as drawn; a tap shows all, another folds it again (desk %s)',
    async (desk) => {
      const text = `here is the log ${desk}:\n${'x '.repeat(900)}`;
      const d = await mine(text, 40, desk);
      assert.deepEqual([fold(d)!.textContent, height(d)], ['Show more · 37 lines', '4.5lh']);
      assert.ok(words(d).startsWith('here is the log'));
      await fire(() => fold(d)!.click());
      assert.deepEqual([fold(d)!.textContent, height(d)], ['Show less', '']);
      await fire(() => fold(d)!.click());
      assert.deepEqual([fold(d)!.textContent, height(d)], ['Show more · 37 lines', '4.5lh']);
    },
  );

  it("of many lines is counted as a post's, by its lines as written, and drawn whole under the fold", async () => {
    const d = await mine(`${LOG}\nwrapped`, 40);
    assert.equal(fold(d)!.textContent, 'Show more · 10 lines');
    assert.ok(words(d).startsWith('1: ok2: ok') && words(d).endsWith('12: okwrapped'));
  });

  it('that starts with a code block has all of it under its Copy while folded', async () => {
    const copied: string[] = [];
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText: async (t: string) => void copied.push(t) } });
    const d = await mine(`\`\`\`\n${LOG}\n\`\`\``, 14);
    assert.match(fold(d)!.textContent!, /^Show more/);
    await fire(() => d.querySelector<HTMLElement>('.chat-code-copy')!.click());
    assert.deepEqual(copied, [LOG]);
  });

  it('opens as a link in it is focused (the browser scrolls it there), brings it into view and stays open drawn anew', async () => {
    const text = `${LOG}\n\nhttps://example.com/far`;
    const scrolled = (d: HTMLElement): Promise<void> =>
      fire(() => d.querySelector('.chat-user .chat-md')!.parentElement!.dispatchEvent(new Event('scroll')));
    const d = await mine(text, 40);
    const link = d.querySelector<HTMLElement>('.chat-user .chat-md a')!;
    const into = vi.spyOn(link, 'scrollIntoView');
    const told: (string | null)[] = []; // to the chat's pin (pane-view.ts): not the <details>' own toggle, a task late in a browser
    d.addEventListener(
      'toggle',
      (e) => (e.target as Element).matches('.chat-item') && told.push(fold(d)!.textContent),
      true,
    );
    link.focus();
    await scrolled(d);
    assert.deepEqual([fold(d)!.textContent, height(d), told], ['Show less', '', ['Show less']]);
    assert.ok(document.activeElement === link, 'the same words: it keeps the focus');
    assert.equal(into.mock.calls.length, 1);
    await scrolled(d);
    assert.equal(fold(d)!.textContent, 'Show less', 'open, it has nothing to scroll');
    assert.equal(fold(await mine(text, 40))!.textContent, 'Show less');
  });

  it.each([
    ['a few words', 'ok', 1],
    ['short of seven lines tall', 'Six.\n\nWith\n\nspace\n\nbetween.', 6.8],
    ['of many lines as written, few as drawn', `\`\`\`\n${'x\n'.repeat(6)}\`\`\``, 6],
  ])('%s: whole, no button', async (_, text, tall) => {
    const d = await mine(text, tall);
    assert.ok(fold(d) === null);
    assert.equal(height(d), '');
    assert.equal(d.querySelectorAll('.chat-user .chat-md').length, 1);
  });

  it('keeps what it replies to and its repository over the fold, out of its lines', async () => {
    const d = await mine(`${quoteLine('you', 'Which one?')}\n\n> Repository: /home/u/src/app\n\nfirst\n${LOG}`, 40);
    const box = d.querySelector('.chat-user .chat-md')!.parentElement!;
    assert.ok(box.textContent!.startsWith('first'));
    assert.ok(!box.contains(d.querySelector('.chat-quote-ref')) && !box.contains(d.querySelector('.chat-repo')));
    assert.ok(d.querySelector('.chat-quote-ref') && d.querySelector('.chat-repo'));
  });

  it('is measured again as its width changes; hidden (its terminal on show), it stays as it was', async () => {
    const d = await mine('turned '.repeat(60), 5);
    const again = (tall: number): Promise<void> =>
      fire(() => {
        lines = tall;
        for (const fn of resized) fn();
      });
    assert.ok(fold(d) === null);
    await again(9);
    assert.equal(fold(d)!.textContent, 'Show more · 6 lines');
    await again(0);
    assert.equal(fold(d)!.textContent, 'Show more · 6 lines');
    await again(5);
    assert.ok(fold(d) === null);
  });

  it('opened, stays open as more comes and as the chat is drawn anew', async () => {
    lines = 40;
    const el = document.body.appendChild(document.createElement('div'));
    const chat = createChatLog(el, { desk: true });
    onTestFinished(() => {
      chat.destroy();
      el.remove();
    });
    const text = `kept ${LOG}`;
    chat.reset([user(text)]);
    await fire(() => fold(el)!.click());
    chat.append([said('Got it.')]);
    assert.equal(fold(el)!.textContent, 'Show less');
    chat.reset([user(text), said('Got it.')]);
    assert.equal(fold(el)!.textContent, 'Show less');
  });

  it('is replied to by its whole words, and Show raw text shows all of it', async () => {
    const text = `raw ${LOG}`;
    const d = await mine(text, 40);
    assert.equal(d.querySelector<HTMLElement>('.chat-user')!.dataset.quote, quoteLine('me', text));
    await fire(() => d.querySelector<HTMLElement>('.chat-more')!.click());
    await fire(() => document.querySelector<HTMLElement>('[data-action="raw"]')!.click());
    assert.equal(d.querySelector('.chat-raw')!.textContent, text);
    assert.ok(fold(d) === null);
  });

  it.each([
    [-300, 1],
    [20, 0],
    [600, 1],
  ])(
    'its top %ipx from the top of the chat as it is folded or opened: brought back into view %i times',
    async (y, times) => {
      lines = 40;
      const el = document.body.appendChild(Object.assign(document.createElement('div'), { className: 'chat-log' }));
      const chat = createChatLog(el);
      onTestFinished(() => {
        chat.destroy();
        el.remove();
      });
      chat.reset([user(`at ${y} ${LOG}`)]);
      const msg = el.querySelector('.chat-user')!;
      vi.spyOn(el, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 300, 600));
      vi.spyOn(msg, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, y, 300, 900));
      const went: string[] = [];
      msg.scrollIntoView = () => void went.push(fold(el)!.textContent!);
      await fire(() => fold(el)!.click());
      await fire(() => fold(el)!.click());
      assert.deepEqual(went, times ? ['Show less', 'Show more · 9 lines'] : []); // its words drawn by then
    },
  );
});
