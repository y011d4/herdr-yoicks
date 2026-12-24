// @vitest-environment happy-dom
// A Desk's chat by topic (topics/Topics.tsx, chat/ChatLog.tsx): a tagged post's chips, the chat filtered to one in place,
// the bar over it, a PC's right pane (Topics ▾ while it is folded) and a phone's sheet, a dot on the topics updated since
// the user last looked (the Desk's activity log). The recorded State: personal runs (hl:personal), its account's p3 is
// w-review (done).

import assert from 'node:assert/strict';
import { act, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, it, vi } from 'vitest';
import { state as recorded } from '../../test/contract.gen.ts';
import { fakeMedia, fire, render } from '../../test/render.ts';
import { openTopic, openWorker } from '../app/nav.ts';
import { createChatLog } from '../chat/ChatLog.tsx';
import { showTodoSource } from '../chat/Message.tsx';
import type { ChatLog } from '../chat/pane-view.ts';
import { getToasts } from '../shared/notify.ts';
import { setAppState, setTopic, store } from '../shared/store.ts';
import { topicColor, topicCss } from '../shared/topic-colors.ts';
import { WIDE_QUERY } from '../theme.ts';
import { quoteLine } from '../transcript/quotes.ts';
import type { TimelineItem } from '../transcript.ts';
import type { ActivityEvent, AppState, DeskTopic } from '../types.ts';
import { readActivity } from './activity.ts';
import {
  setTopicsFolded,
  showTopicList,
  TopicBar,
  TopicLinks,
  TopicMark,
  TopicSheet,
  TopicsButton,
  TopicsMenu,
  TopicsPane,
} from './Topics.tsx';

const settle = (): Promise<void> =>
  act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });

const u = (text: string): TimelineItem => ({ kind: 'user', text, sidechain: false, ts: null });
const a = (text: string): TimelineItem => ({ kind: 'assistant', text, sidechain: false, ts: null });
const CHAT = [
  u('Add image paste.'),
  a('<!-- topic img: mock, then the API -->\nPlan.'),
  u('[yoicks] started w-review (pane p3) in /src/a; delivered to w-review: go'),
  a('<!-- topic img (w-review): PR #1 is open -->\nIt waits for CI.'),
  u('Fix the flaky test.'),
  a('<!-- thread w-docs: found it -->\nA race.'),
  u('one more thing'),
];

const ev = (id: number, kind: ActivityEvent['kind'], rest: Partial<ActivityEvent> = {}): ActivityEvent => ({
  id,
  at: 1_000_000 + id * 60_000,
  kind,
  text: '',
  agent: null,
  url: null,
  detail: null,
  due: null,
  count: 1,
  since: null,
  notice: null,
  toolUse: null,
  topic: null,
  ...rest,
});
// newest first, as the bridge answers: img's worker blocked after the user's last look (1), the user's own tick on w-docs's
// item (no news), w-docs's report before that look
const EVENTS = [
  ev(3, 'worker_status', { text: 'blocked', agent: 'w-review' }),
  ev(2, 'todo_done', { text: 'x', agent: 'w-docs' }),
  ev(1, 'report', { text: 'found it', agent: 'w-docs', topic: 'w-docs' }),
];
let events: ActivityEvent[] = [];
let seenPosts: unknown[] = [];
// the Desk's topics from its whole transcript (GET …/topics), and the posts of each (GET …/topics/:slug)
let whole: DeskTopic[] = [];
let older: Record<string, TimelineItem[]> = {};
let held: Promise<void> = Promise.resolve(); // a topic's posts answered once it settles
let heldList: Promise<void> = Promise.resolve(); // the topics likewise
/** the recorded State, personal's last look at its activity log `seen`, its newest event `last` */
function withSeen(seen: number, last = 3): AppState {
  const s = structuredClone(recorded);
  s.orchestrators.find((o) => o.name === 'personal')!.activity = { last, seen, seenAt: null };
  return s;
}

let log: ChatLog | null = null;
let chat: HTMLElement;
const unmounts: (() => Promise<void>)[] = [];
async function draw(node: ReactNode): Promise<HTMLElement> {
  const r = await render(node);
  unmounts.push(r.unmount);
  return r.container;
}
const $ = (el: ParentNode, sel: string): HTMLElement | null => el.querySelector<HTMLElement>(sel);
const texts = (el: ParentNode, sel: string): string[] =>
  [...el.querySelectorAll<HTMLElement>(sel)].map((e) => e.textContent!.trim());
// the color of the topic mark in it (TopicMark)
const mark = (el: ParentNode): string | undefined => $(el, '[data-topic-mark]')?.dataset.topicMark;
// the chat's rows: a run of one topic's items (data-topic-run) its items, under its name
const flat = (el: Element): Element[] =>
  [...el.children].flatMap((e) => (e.hasAttribute('data-topic-run') ? [...e.children].slice(1) : [e]));
// what the chat shows of its items, the lines between them, by their words
const shown = (): string[] =>
  flat(chat).flatMap((e) =>
    e.classList.contains('chat-gap')
      ? [`— ${e.textContent} —`]
      : e.matches('.chat-item')
        ? [(e.matches('.chat-notice') ? e : e.querySelector('.chat-md'))?.textContent ?? '']
        : e.hasAttribute('data-topic-pending')
          ? ['(pending)']
          : [],
  );
const escape = (on: EventTarget = document): Promise<void> =>
  fire(() => on.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
const IMG = { desk: 'personal', slug: 'img' };

beforeEach(async () => {
  fakeMedia(WIDE_QUERY, true);
  setAppState(withSeen(1));
  events = [];
  seenPosts = [];
  whole = [];
  older = {};
  held = Promise.resolve();
  heldList = Promise.resolve();
  vi.stubGlobal('fetch', (url: string, init?: RequestInit) => {
    if (url.endsWith('/api/orchestrators/personal/activity'))
      return Promise.resolve({ ok: true, status: 200, json: async () => ({ events, more: false }) });
    if (url.endsWith('/activity/seen')) seenPosts.push(JSON.parse(String(init?.body)));
    if (url.endsWith('/api/orchestrators/personal/topics'))
      return heldList.then(() => ({ ok: true, status: 200, json: async () => ({ topics: whole }) }));
    const slug = /\/api\/orchestrators\/personal\/topics\/([^/]+)$/.exec(url)?.[1];
    if (slug) return held.then(() => ({ ok: true, status: 200, json: async () => ({ items: older[slug] ?? [] }) }));
    return Promise.resolve({ ok: true, status: 200, json: async () => ({ ok: true }) });
  });
  chat = document.body.appendChild(document.createElement('div'));
  await act(async () => {
    log = createChatLog(chat, { desk: true, deskName: 'personal' });
    log.reset(CHAT);
  });
});
afterEach(async () => {
  for (const un of unmounts.splice(0)) await un();
  await act(async () => {
    log?.destroy();
    await Promise.resolve();
  });
  chat.remove();
  setTopicsFolded(false);
  localStorage.clear();
  setTopic('personal', null);
  store.view.deskMode = false;
  store.view.activePaneId = null;
  setAppState(null);
  vi.unstubAllGlobals();
});

describe("a Desk's chat by topic", () => {
  const runs = (): HTMLElement[] => [...chat.querySelectorAll<HTMLElement>('[data-topic-run]')];

  it('puts each run of one topic under its color and its name, the rest as they are', () => {
    assert.deepEqual(
      runs().map((r) => [
        r.dataset.topicRun,
        r.querySelectorAll('.chat-item').length,
        r.firstElementChild!.textContent,
        mark(r.firstElementChild!),
      ]),
      [
        ['img', 4, '# img', topicColor('img')],
        ['w-docs', 2, '# w-docs', topicColor('w-docs')],
      ],
    );
    assert.ok(
      runs().every((r) => r.getAttribute('style')!.includes(topicCss(r.dataset.topicRun!))),
      'its bar in its color',
    );
    assert.ok(
      [...chat.children].some((e) => e.matches('.chat-user') && e.textContent === 'one more thing'),
      'in no topic yet: in none',
    );
  });

  it("names a post's topic on its run alone, no chip, its workers by name still", () => {
    assert.deepEqual(texts(chat, '.chat-thread [data-topic]'), []);
    assert.ok($(chat, '.chat-thread [data-agent="w-review"]'));
  });

  it('leaves a post of two topics out of any run, a chip for each; a worker named alone keeps its name', async () => {
    await act(async () =>
      log!.append([
        a('<!-- thread w-docs, w-review: both moved -->\nBoth.'),
        a('<!-- topic w-docs (w-docs) -->\nDone.'),
      ]),
    );
    const both = [...chat.children].find((e) => e.matches('.chat-assistant') && e.textContent!.includes('Both.'))!;
    assert.deepEqual(
      [texts(both, '[data-topic]'), [...both.querySelectorAll<HTMLElement>('[data-topic]')].map(mark)],
      [
        ['#w-docs', '#img'],
        [topicColor('w-docs'), topicColor('img')],
      ],
    );
    assert.deepEqual(
      runs().map((r) => r.dataset.topicRun),
      ['img', 'w-docs', 'w-docs'],
    );
    assert.ok($(runs().at(-1)!, '.chat-thread [data-agent="w-docs"]'), 'no summary, one worker: its name');
  });

  it('gives topics shown together a color each, though their hashes collide', async () => {
    const hash = Array.from({ length: 200 }, (_, i) => `c${i}`); // never shown: their hashes' colors
    const [x, y] = hash.filter((s) => topicColor(s) === topicColor(hash[0])).slice(0, 2);
    await act(async () =>
      log!.reset([u('two things'), a(`<!-- topic ${x}: one -->\nOne.`), a(`<!-- topic ${y}: two -->\nTwo.`)]),
    );
    assert.deepEqual(
      runs().map((r) => r.dataset.topicRun),
      [x, y],
    );
    assert.notEqual(mark(runs()[0]), mark(runs()[1]));
  });

  it("draws no runs in a worker's pane chat", async () => {
    const el = document.body.appendChild(document.createElement('div'));
    const pane = createChatLog(el, {});
    await act(async () => pane.reset(CHAT));
    assert.ok(el.querySelector('[data-topic-run]') === null && el.querySelector('.chat-assistant'));
    await act(async () => {
      pane.destroy();
      await Promise.resolve();
    });
    el.remove();
  });

  describe("filtered in place from a post's chip", () => {
    beforeEach(() => fire(() => $(chat, '[data-topic="img"]')!.click()));

    it('is on its topic', () => assert.deepEqual(store.topic, IMG));

    it('shows its items, a line per run of the rest, the unanswered message at its end', () =>
      assert.deepEqual(shown(), [
        'Add image paste.',
        'Plan.',
        '[yoicks] started w-review (pane p3) in /src/a; delivered to w-review: go',
        'It waits for CI.',
        '— 2 messages in other topics —',
        'one more thing',
        '(pending)',
      ]));

    it('shows the rest of a run dimmed at its line, and hides it again', async () => {
      await fire(() => $(chat, '[data-action="topic-gap"]')!.click());
      assert.deepEqual(texts(chat, '[data-topic-peek] .chat-md'), ['Fix the flaky test.', 'A race.']);
      await fire(() => $(chat, '[data-action="topic-gap"]')!.click());
      assert.ok($(chat, '[data-topic-peek]') === null);
    });

    it('shows the whole chat again at the chip picked again', async () => {
      await fire(() => $(chat, '[data-topic="img"]')!.click());
      assert.equal(store.topic, null);
    });
  });

  it("files an older thread tag's posts under its topic", async () => {
    await fire(() => setTopic('personal', 'w-docs'));
    assert.deepEqual(shown(), [
      '— 4 messages in other topics —',
      'Fix the flaky test.',
      'A race.',
      'one more thing',
      '(pending)',
    ]);
  });

  describe('the bar over it', () => {
    let bar: HTMLElement;
    beforeEach(async () => {
      bar = await draw(<TopicBar desk="personal" />);
    });

    it("isn't there while the chat shows all", () => assert.equal(bar.textContent, ''));

    describe('filtered to a topic', () => {
      beforeEach(() => fire(() => setTopic('personal', 'img')));

      it("says its topic, its workers and how many of the chat's items it shows", () =>
        assert.equal($(bar, '[data-topic-bar]')!.textContent, 'Showing# imgw-review5 of 7Show all ×'));

      it('marks its topic with its color', () => assert.equal(mark($(bar, '[data-topic-bar]')!), topicColor('img')));

      it('shows the whole chat again at Show all', async () => {
        await fire(() => $(bar, '[data-action="topic-clear"]')!.click());
        assert.equal(store.topic, null);
      });

      it('shows the whole chat again at Escape', async () => {
        await escape();
        assert.equal(store.topic, null);
        assert.equal(chat.querySelectorAll('.chat-item').length, CHAT.length);
      });

      it('leaves an Escape typed in a field to the field', async () => {
        const field = document.body.appendChild(document.createElement('textarea'));
        field.focus();
        await escape(field);
        field.remove();
        assert.deepEqual(store.topic, IMG);
      });
    });
  });

  it("shows the whole chat to take the user to a post filtered out (a to-do item's, an activity row's)", async () => {
    await fire(() => setTopic('personal', 'w-docs'));
    await fire(() => showTodoSource('personal', { lines: [quoteLine('you', 'Plan.')], post: CHAT[1] }));
    assert.equal(store.topic, null);
  });

  it('files a message by its answer once one comes', async () => {
    await fire(() => setTopic('personal', 'w-docs'));
    await act(async () => log!.append([a('<!-- thread w-docs: and its test -->\nAdded.')]));
    assert.deepEqual(shown(), [
      '— 4 messages in other topics —',
      'Fix the flaky test.',
      'A race.',
      'one more thing',
      'Added.',
    ]);
  });

  describe("a worker's name in the Desk's chat on show", () => {
    let focused: string[];
    beforeEach(() => {
      store.view.deskMode = true;
      store.view.activePaneId = 'hl:personal';
      focused = [];
      vi.stubGlobal('fetch', (url: string) => {
        focused.push(url);
        return Promise.resolve({ ok: true, status: 200, json: async () => ({ ok: true }) });
      });
    });

    it('filters the chat to the topic a tag last put the worker under, from a notice', async () => {
      await fire(() => $(chat, '.chat-notice [data-agent="w-review"]')!.click());
      assert.deepEqual(store.topic, IMG);
    });

    it('opens the agent itself (in herdr, on a PC) where the chat is filtered to its topic already', async () => {
      await fire(() => setTopic('personal', 'img'));
      await fire(() => $(chat, '.chat-thread [data-agent="w-review"]')!.click());
      assert.deepEqual(focused, ['/api/panes/p3/focus']);
    });
  });

  it.each([
    ['its line', '> Reading:'],
    ["an older app's line", '> Topic:'],
  ])(
    'shows a message sent reading the topic at its end, pending, with its label, until its answer files it (%s)',
    async (_, head) => {
      await fire(() => setTopic('personal', 'img'));
      await act(async () => log!.append([u(`${head} img — PR #1 is open\n\nand the docs?`)]));
      assert.deepEqual(
        shown().slice(-4),
        ['one more thing', '(pending)', 'and the docs?', '(pending)'],
        'not filed by the topic it was sent reading',
      );
      const sent = [...chat.querySelectorAll<HTMLElement>('.chat-user .chat-bubble')].at(-1)!;
      assert.equal(sent.textContent, 'and the docs?', 'its words alone: the topic it was sent reading never shown');
      await act(async () => log!.append([a('<!-- thread w-docs: and its docs -->\nOn it.')]));
      assert.ok(!shown().includes('and the docs?'), 'answered in another topic: filed there');
    },
  );
});

describe("a PC's Topics ▾ (its pane folded)", () => {
  let menu: HTMLElement;
  const picks = (): string[] => [...document.querySelectorAll<HTMLElement>('[data-pick]')].map((e) => e.dataset.pick!);
  const dotted = (): string[] =>
    [...document.querySelectorAll<HTMLElement>('[data-pick]')]
      .filter((e) => $(e, '[data-topic-new]'))
      .map((e) => e.dataset.pick!);
  const open = (): Promise<void> => fire(() => $(menu, '[data-action="topics"]')!.click());
  const show = async (): Promise<void> => {
    setTopicsFolded(true);
    menu = await draw(<TopicsMenu desk="personal" />);
    await settle();
  };

  it('lists the topics newest first, each with its latest summary', async () => {
    await show();
    await open();
    assert.deepEqual(picks(), ['w-docs', 'img']);
    assert.ok($(document.body, '[data-pick="img"]')!.textContent!.includes('PR #1 is open'));
    assert.deepEqual(
      picks().map((s) => mark($(document.body, `[data-pick="${s}"]`)!)),
      picks().map(topicColor),
      'each with its color',
    );
  });

  it('filters the chat at a pick', async () => {
    await show();
    await open();
    await fire(() => $(document.body, '[data-pick="img"]')!.click());
    assert.deepEqual(store.topic, IMG);
  });

  it("marks nothing before the user's first look", async () => {
    setAppState(withSeen(0));
    events = EVENTS;
    await show();
    assert.ok($(menu, '.mantine-Indicator-indicator') === null);
  });

  describe('with news since the last look', () => {
    beforeEach(async () => {
      events = EVENTS;
      await show();
    });

    it('says one moved on Topics ▾', () => assert.ok($(menu, '.mantine-Indicator-indicator')));

    it('lists them last updated first, a dot only on what came after the look', async () => {
      await open();
      assert.deepEqual(picks(), ['img', 'w-docs'], 'img moved last (its worker), though w-docs posted last');
      assert.deepEqual(dotted(), ['img']);
    });

    it('marks nothing while open, its close being the look up to the newest', async () => {
      await open();
      assert.deepEqual(seenPosts, []);
      await fire(() => $(document.body, '[data-pick="w-docs"]')!.click());
      await settle();
      assert.deepEqual(seenPosts, [{ id: 3 }]);
    });

    it("dots nothing once the State's mark has moved past them", async () => {
      await fire(() => setAppState(withSeen(3)));
      assert.ok($(menu, '.mantine-Indicator-indicator') === null);
      await open();
      assert.ok($(document.body, '[data-topics] [data-topic-new]') === null);
    });

    it('marks nothing at a close with nothing newer', async () => {
      await fire(() => setAppState(withSeen(3)));
      await open();
      await escape();
      await settle();
      assert.deepEqual(seenPosts, []);
    });
  });
});

describe("a phone's topbar Topics and its sheet", () => {
  let bar: HTMLElement;
  let setWide: (on: boolean) => Promise<void>;
  const rows = (): HTMLElement[] => [
    ...document.querySelectorAll<HTMLElement>('[data-topic-sheet] [data-action^="topic-"]'),
  ];
  const button = (): HTMLElement | null => $(bar, '[data-action="topics-sheet"]');
  beforeEach(async () => {
    setWide = fakeMedia(WIDE_QUERY, false);
    events = EVENTS;
    bar = await draw(
      <>
        <TopicsButton desk="personal" />
        <TopicSheet desk="personal" />
      </>,
    );
    await settle();
  });

  it('counts on its corner those updated since the last look', () => {
    assert.equal($(bar, '[data-topics-new]')!.textContent, '1');
    assert.equal(button()!.getAttribute('aria-label'), 'Topics, 1 updated since you last looked');
  });

  it('dots on its sheet those updated since the last look', async () => {
    await fire(() => showTopicList(true));
    assert.deepEqual(
      rows()
        .filter((e) => $(e, '[data-topic-new]'))
        .map((e) => e.dataset.action),
      ['topic-img'],
    );
  });

  it('opens the sheet, a pick filtering the chat and the close being the look', async () => {
    await fire(() => button()!.click());
    assert.deepEqual(
      rows().map((e) => e.dataset.action),
      ['topic-img', 'topic-w-docs'],
    );
    assert.deepEqual(rows().map(mark), ['img', 'w-docs'].map(topicColor), 'each with its color');
    assert.equal(button()!.getAttribute('aria-expanded'), 'true');
    await fire(() => document.querySelector<HTMLElement>('[data-topic-sheet] [data-action="topic-img"]')!.click());
    await settle();
    assert.deepEqual([store.topic, seenPosts], [IMG, [{ id: 3 }]]);
  });

  it('counts nothing once nothing is new', async () => {
    await fire(() => setAppState(withSeen(3)));
    assert.ok($(bar, '[data-topics-new]') === null && button()!.getAttribute('aria-label') === 'Topics');
  });

  it("isn't there on a PC, whose pane has them", async () => {
    await setWide(true);
    assert.ok(button() === null);
  });
});

describe("a PC's right pane of topics", () => {
  let p: HTMLElement;
  const picks = (): string[] =>
    [...p.querySelectorAll<HTMLElement>('#topics-pane [data-pick]')].map((e) => e.dataset.pick!);
  const current = (): string[] =>
    [...p.querySelectorAll<HTMLElement>('#topics-pane [data-pick][aria-current="true"]')].map((e) => e.dataset.pick!);
  const dots = (): string[] =>
    [...p.querySelectorAll<HTMLElement>('#topics-pane [data-pick]')]
      .filter((e) => $(e, '[data-topic-new]'))
      .map((e) => e.dataset.pick!);
  const pick = (slug: string): Promise<void> => fire(() => $(p, `[data-pick="${slug}"]`)!.click());
  const pane = async (): Promise<void> => {
    p = await draw(
      <>
        <TopicsMenu desk="personal" />
        <TopicsPane desk="personal" covered={false} />
      </>,
    );
    await settle();
  };
  /** an event of img's, the State's newest then */
  const news = async (id: number): Promise<void> => {
    events = [ev(id, 'report', { text: 'CI is green', agent: 'w-review', topic: 'img' }), ...events];
    await fire(() => setAppState(withSeen(1, id)));
    await settle();
  };

  describe('with its log read', () => {
    beforeEach(async () => {
      events = EVENTS;
      await pane();
    });

    it('lists Everything, then the topics last updated first', () =>
      assert.deepEqual(picks(), ['', 'img', 'w-docs'], 'img: its worker moved last'));

    it("has Everything current while the chat shows all, with the chat's count of items", () => {
      assert.deepEqual(current(), ['']);
      assert.ok($(p, '[data-pick=""]')!.textContent!.includes('7 items'));
    });

    it('shows each topic with its latest summary and its workers by name', () =>
      assert.ok(['PR #1 is open', 'w-review'].every((w) => $(p, '[data-pick="img"]')!.textContent!.includes(w))));

    it('marks each topic with its color, Everything with none', () =>
      assert.deepEqual(
        picks().map((s) => mark($(p, `#topics-pane [data-pick="${s}"]`)!)),
        [undefined, topicColor('img'), topicColor('w-docs')],
      ));

    it('filters the chat at a pick, marking it current', async () => {
      await pick('img');
      assert.deepEqual([store.topic, current()], [IMG, ['img']]);
      assert.deepEqual(shown().slice(0, 2), ['Add image paste.', 'Plan.']);
    });

    it('shows all again at the topic picked again', async () => {
      await pick('img');
      await pick('img');
      assert.equal(store.topic, null);
    });

    it('shows all again at Everything', async () => {
      await pick('w-docs');
      assert.deepEqual(current(), ['w-docs']);
      await pick('');
      assert.deepEqual([store.topic, current()], [null, ['']]);
    });

    it('dots those updated since the last look, its head counting them', () => {
      assert.deepEqual(dots(), ['img']);
      assert.equal($(p, '[data-topics-new]')!.textContent, '1 updated');
    });

    it("dots nothing on the topic on show, looked at on this device alone, the Desk's mark staying", async () => {
      await pick('img');
      await settle();
      assert.deepEqual([dots(), $(p, '[data-topics-new]'), seenPosts], [[], null, []]);
      assert.deepEqual(JSON.parse(localStorage.getItem('herdr_topics_looked')!), { personal: { img: 3 } });
    });

    it('dots no news of the topic on show, looked at as it comes', async () => {
      await pick('img');
      await settle();
      await news(4);
      assert.deepEqual(dots(), []);
    });

    it('dots news of a topic looked at once it is no longer on show', async () => {
      await pick('img');
      await settle();
      await pick('');
      await news(5);
      assert.deepEqual(dots(), ['img']);
    });

    it("marks them all looked at by its head's count, up to the newest", async () => {
      await fire(() => $(p, '[data-action="topics-seen"]')!.click());
      assert.deepEqual(seenPosts, [{ id: 3 }]);
    });

    it('hides Topics ▾ while it shows, its handle on its left edge', () => {
      assert.ok($(p, '#topics-pane:not([data-folded])') && !$(p, '[data-action="topics"]'));
      assert.ok($(p, '#topics-pane [role="separator"][aria-controls="topics-pane"]'));
    });

    it("folds to a strip at the window's edge at ⇥, Topics ▾ back, the choice kept, the focus on the strip", async () => {
      await fire(() => $(p, '[data-action="topics-fold"]')!.click());
      assert.ok($(p, '#topics-pane[data-folded]') && $(p, '[data-action="topics"]'));
      assert.equal(localStorage.getItem('herdr_topics_folded'), '1');
      const unfold = $(p, '[data-action="topics-unfold"]')!;
      assert.equal(unfold.getAttribute('aria-label'), 'Show the topics, 1 updated');
      assert.ok(document.activeElement === unfold);
    });

    it('opens again from its strip, the choice dropped, the focus on ⇥', async () => {
      await fire(() => $(p, '[data-action="topics-fold"]')!.click());
      await fire(() => $(p, '[data-action="topics-unfold"]')!.click());
      assert.ok($(p, '#topics-pane:not([data-folded])') && !$(p, '[data-action="topics"]'));
      assert.equal(localStorage.getItem('herdr_topics_folded'), null);
      assert.ok(document.activeElement === $(p, '[data-action="topics-fold"]'));
    });
  });

  it("is a Desk's first look as it first shows one never looked at, once", async () => {
    setAppState(withSeen(0));
    events = EVENTS;
    await act(async () => {
      await readActivity('personal');
    }); // its log as read (not an earlier test's)
    await pane();
    events = [...EVENTS];
    await fire(() => setAppState(withSeen(0, 4)));
    await settle(); // read again, the State's mark not moved yet
    assert.deepEqual(seenPosts, [{ id: 3 }]);
  });

  it('shows Everything alone while the chat has no topic', async () => {
    await act(async () => log!.reset([u('hello'), a('Hi.')]));
    await pane();
    assert.deepEqual(picks(), ['']);
    assert.ok($(p, '#topics-pane')!.textContent!.includes('No topics yet'));
  });

  it('stays while its Desk runs, its chat not on show yet (a Desk switched to, or a reload), its list to come', async () => {
    await pane();
    await act(async () => {
      log!.destroy();
      log = null;
      await Promise.resolve();
    });
    assert.deepEqual(picks(), ['']);
    assert.ok(!$(p, '#topics-pane')!.textContent!.includes('No topics yet'));
  });

  it("isn't there for a stopped Desk", async () => {
    await pane();
    await fire(() => {
      const s = withSeen(1);
      s.orchestrators.find((o) => o.name === 'personal')!.paneId = null;
      setAppState(s);
    });
    assert.ok($(p, '#topics-pane') === null);
  });
});

describe("a topic's mark", () => {
  it('is drawn in its color, hidden from a screen reader (its name says it)', async () => {
    const m = $(await draw(<TopicMark slug="img" />), '[data-topic-mark]')!;
    assert.ok(m.getAttribute('style')!.includes(topicCss('img')), m.getAttribute('style')!);
    assert.equal(m.getAttribute('aria-hidden'), 'true');
  });
});

// The chat has only its transcript's tail: the bridge reads the topics of the whole of it, and a topic's posts.
describe('topics older than the part of the chat loaded', () => {
  const at = (text: string, ts: number): TimelineItem => ({ kind: 'assistant', text, sidechain: false, ts });
  const TAIL = [{ ...u('Add image paste.'), ts: 4_000 }, at('<!-- topic img: mock, then the API -->\nPlan.', 5_000)];
  let p: HTMLElement;
  beforeEach(async () => {
    whole = [
      { slug: 'old-research', summary: 'looked it up', last: 1_000, workers: ['w-old'], parent: '' },
      { slug: 'img', summary: 'mock, then the API', last: 5_000, workers: [], parent: '' },
      { slug: 'later', summary: 'w-old again', last: 3_000, workers: ['w-old'], parent: '' },
    ];
    older = {
      'old-research': [
        at('<!-- topic old-research (w-old): looked it up -->\nFound.\n\n<!-- suggest\nmore\n-->', 1_000),
      ],
      img: [
        at('<!-- topic img: earlier -->\nBefore.', 2_000),
        at('<!-- topic img: mock, then the API -->\nPlan.', 5_000),
      ],
    };
    await act(async () => log!.reset(TAIL));
    await settle();
    p = await draw(
      <>
        <TopicBar desk="personal" />
        <TopicsPane desk="personal" covered={false} />
      </>,
    );
    await settle();
  });
  afterEach(async () => {
    // none left for the tests after
    whole = [];
    await act(async () => log!.reset(CHAT));
    await settle();
  });

  it('lists them with those of the tail, last updated first, each with its summary and its workers', () => {
    assert.deepEqual(
      [...p.querySelectorAll<HTMLElement>('#topics-pane [data-pick]')].map((e) => e.dataset.pick),
      ['', 'img', 'later', 'old-research'],
    );
    assert.ok(['looked it up', 'w-old'].every((w) => $(p, '[data-pick="old-research"]')!.textContent!.includes(w)));
    assert.ok(
      !('old-research' in JSON.parse(localStorage.getItem('herdr_topic_colors') ?? '{}')),
      "no color given to one the chat never showed: its hash's",
    );
  });

  it("shows an older topic's posts, read from the bridge, the chat's items in a line", async () => {
    await fire(() => setTopic('personal', 'old-research'));
    await settle();
    assert.deepEqual(shown(), ['Found.', '— 2 messages in other topics —']);
    assert.equal(chat.querySelector('[data-topic-run]')?.getAttribute('data-topic-run'), 'old-research');
    assert.deepEqual(texts(chat, '.chat-thread [data-topic]'), [], 'no chip: its run names it');
    assert.equal($(p, '[data-topic-bar]')!.textContent, 'Showing# old-researchw-old1 of 3Show all ×');
  });

  it("shows a topic's posts older than the tail before those in it, none twice", async () => {
    await fire(() => setTopic('personal', 'img'));
    await settle();
    assert.deepEqual(shown(), ['Before.', 'Add image paste.', 'Plan.']);
  });

  it("shows an older topic's posts though the chat's part shows nothing (a tail of hidden tool calls)", async () => {
    await act(async () => log!.reset([]));
    await settle();
    await fire(() => setTopic('personal', 'old-research'));
    await settle();
    assert.deepEqual(shown(), ['Found.']);
  });

  it('keeps the older posts on show as the chat loads again (a reconnect), read again under them', async () => {
    await fire(() => setTopic('personal', 'old-research'));
    await settle();
    older['old-research'] = [
      ...older['old-research'],
      at('<!-- topic old-research (w-old): one more -->\nMore.', 1_500),
    ];
    let release = (): void => {};
    held = new Promise((r) => {
      release = r;
    });
    await act(async () => log!.reset(TAIL));
    await settle(); // its topics read again, its posts not yet
    assert.deepEqual(shown(), ['Found.', '— 2 messages in other topics —'], 'not gone while it is read again');
    release();
    await settle();
    assert.deepEqual(shown(), ['Found.', 'More.', '— 2 messages in other topics —']);
  });

  it("opens the agent at a worker's name on an older post of the topic on show, not the worker's latest topic", async () => {
    store.view.deskMode = true;
    store.view.activePaneId = 'hl:personal';
    await fire(() => setTopic('personal', 'old-research'));
    await settle();
    await fire(() => $(chat, '.chat-thread [data-agent="w-old"]')!.click());
    assert.deepEqual([store.topic?.slug, getToasts().at(-1)?.title], ['old-research', 'Agent not found']);
  });

  it("leaves a to-do item's topic tapped while the topics are read to one picked meanwhile", async () => {
    whole = [];
    await act(async () => log!.reset([...TAIL]));
    await settle(); // none older now
    whole = [{ slug: 'old-research', summary: 'looked it up', last: 1_000, workers: ['w-old'], parent: '' }];
    let release = (): void => {};
    heldList = new Promise((r) => {
      release = r;
    });
    await act(async () => log!.reset([...TAIL]));
    await fire(() => openTopic('personal', 'old-research'));
    await fire(() => setTopic('personal', 'img'));
    release();
    await settle();
    assert.deepEqual(store.topic, IMG);
  });

  it('drops posts read for a transcript a Clear left: answered after its new topics', async () => {
    let release = (): void => {};
    held = new Promise((r) => {
      release = r;
    });
    await fire(() => setTopic('personal', 'old-research'));
    await settle(); // its posts on their way
    whole = [];
    await act(async () => log!.reset([]));
    await settle(); // the new session's topics: none
    release();
    await settle();
    assert.deepEqual(shown(), []);
  });

  it('takes the chat to its end as the older posts of the topic picked come, then a pin follows them', async () => {
    let release = (): void => {};
    held = new Promise((r) => {
      release = r;
    });
    await fire(() => setTopic('personal', 'old-research'));
    await settle();
    const tops: number[] = [];
    Object.defineProperty(chat, 'scrollHeight', { configurable: true, get: () => 900 });
    Object.defineProperty(chat, 'scrollTop', {
      configurable: true,
      get: () => 0,
      set: (v: number) => {
        tops.push(v);
      },
    });
    let loads = 0;
    chat.addEventListener('load', () => loads++, { capture: true });
    release();
    await settle();
    assert.deepEqual([shown()[0], tops.includes(900), loads > 0], ['Found.', true, true]);
  });

  it("opens an older topic from a to-do item tapped while the Desk's topics are still read", async () => {
    whole = [];
    await act(async () => log!.reset([...TAIL]));
    await settle(); // none older now
    whole = [{ slug: 'old-research', summary: 'looked it up', last: 1_000, workers: ['w-old'], parent: '' }];
    let release = (): void => {};
    heldList = new Promise((r) => {
      release = r;
    });
    await act(async () => log!.reset([...TAIL]));
    const toasts = getToasts().length;
    await fire(() => openTopic('personal', 'old-research'));
    release();
    await settle();
    assert.deepEqual([store.topic, getToasts().length], [{ desk: 'personal', slug: 'old-research' }, toasts]);
  });

  it('takes, of to-do items tapped while the topics are read, the last tap, and none once a topic was picked and left', async () => {
    whole = [];
    await act(async () => log!.reset([...TAIL]));
    await settle(); // none older now
    whole = [
      { slug: 'old-research', summary: 'looked it up', last: 1_000, workers: ['w-old'], parent: '' },
      { slug: 'older', summary: 'x', last: 500, workers: [], parent: '' },
    ];
    let release = (): void => {};
    heldList = new Promise((r) => {
      release = r;
    });
    await act(async () => log!.reset([...TAIL]));
    await fire(() => openTopic('personal', 'old-research'));
    await fire(() => openTopic('personal', 'older'));
    release();
    await settle();
    assert.deepEqual(store.topic, { desk: 'personal', slug: 'older' });
    await fire(() => setTopic('personal', null));
    heldList = new Promise((r) => {
      release = r;
    });
    await act(async () => log!.reset([...TAIL]));
    await fire(() => openTopic('personal', 'nope'));
    await fire(() => setTopic('personal', 'img'));
    await fire(() => setTopic('personal', null));
    whole = [...whole, { slug: 'nope', summary: '', last: 1, workers: [], parent: '' }];
    release();
    await settle();
    assert.equal(store.topic, null);
  });

  it('opens an older topic from a to-do item', async () => {
    const toasts = getToasts().length;
    await fire(() => openTopic('personal', 'old-research'));
    await settle();
    assert.deepEqual([store.topic, getToasts().length], [{ desk: 'personal', slug: 'old-research' }, toasts]);
    assert.deepEqual(shown(), ['Found.', '— 2 messages in other topics —']);
  });
});

// A post's parent line puts its topic under the one it branched from, one level deep: theme-menu names chart, itself a
// branch of theme.
describe('a topic branched from another', () => {
  const at = (text: string, ts: number): TimelineItem => ({ kind: 'assistant', text, sidechain: false, ts });
  const FAMILY = [
    at('<!-- topic theme (w-theme): #57 merged -->\nMerged.', 1_000),
    at('<!-- topic chart (w-chart): PR #62 is open -->\n<!-- parent theme -->\nIts own PR.', 2_000),
    at('<!-- topic deps: up to date -->\nDone.', 3_000),
    at('<!-- topic theme-menu: A or B? -->\n<!-- parent chart -->\nPick one.', 2_500),
    at('<!-- topic chart: CI is green -->\nGreen.', 2_600),
  ];
  // each topic of the list on show, the one it is indented under
  const under = (sel: string, slug: (e: HTMLElement) => string | undefined): string[] =>
    [...document.querySelectorAll<HTMLElement>(sel)].map(
      (e) => slug(e)! + (e.dataset.under ? ` < ${e.dataset.under}` : ''),
    );
  const paneRows = (): string[] => under('#topics-pane [data-pick]:not([data-pick=""])', (e) => e.dataset.pick);
  const links = (): HTMLElement | null => document.querySelector('nav');
  const show = async (items: TimelineItem[], node: ReactNode): Promise<void> => {
    await act(async () => log!.reset(items));
    await settle();
    await draw(node);
    await settle();
  };
  const PANE = (
    <>
      <TopicBar desk="personal" />
      <TopicLinks desk="personal" />
      <TopicsPane desk="personal" covered={false} />
    </>
  );
  afterEach(async () => {
    whole = [];
    await act(async () => log!.reset(CHAT));
    await settle();
  });

  it('is indented under its parent in the pane, the branches newest first, its line never in the chat', async () => {
    await show(FAMILY, PANE);
    assert.deepEqual(paneRows(), ['deps', 'theme', 'chart < theme', 'theme-menu < theme']);
    assert.ok(!chat.textContent!.includes('parent') && !chat.innerHTML.includes('<!--'), chat.textContent!);
  });

  it('is indented under its parent in Topics ▾', async () => {
    setTopicsFolded(true);
    await show(FAMILY, <TopicsMenu desk="personal" />);
    await fire(() => document.querySelector<HTMLElement>('[data-action="topics"]')!.click());
    assert.deepEqual(
      under('[data-topics] [data-pick]', (e) => e.dataset.pick),
      ['deps', 'theme', 'chart < theme', 'theme-menu < theme'],
    );
  });

  it("is indented under its parent in a phone's sheet", async () => {
    fakeMedia(WIDE_QUERY, false);
    await show(FAMILY, <TopicSheet desk="personal" />);
    await fire(() => showTopicList(true));
    assert.deepEqual(
      under('[data-topic-sheet] [data-action^="topic-"]', (e) => e.dataset.action!.slice(6)),
      ['deps', 'theme', 'chart < theme', 'theme-menu < theme'],
    );
    await fire(() => showTopicList(false));
  });

  it('takes its family up with its news, the dot on it alone', async () => {
    events = [ev(3, 'worker_status', { text: 'done', agent: 'w-chart' })];
    await show(FAMILY, PANE);
    assert.deepEqual(paneRows(), ['theme', 'chart < theme', 'theme-menu < theme', 'deps']);
    const dotted = [...document.querySelectorAll<HTMLElement>('#topics-pane [data-topic-new]')];
    assert.deepEqual(
      dotted.map((e) => e.closest<HTMLElement>('[data-pick]')!.dataset.pick),
      ['chart'],
    );
    await fire(() => setTopic('personal', 'theme'));
    await settle();
    assert.equal(links()!.querySelectorAll('[data-pick="chart"] [data-topic-new]').length, 1, 'still, its parent open');
  });

  it("dots, of topics that share a worker, the one an event names; a tap on the worker's name opens its latest", async () => {
    const shared = [
      at('<!-- topic theme (w-chart): #57 merged -->\nMerged.', 1_000),
      at('<!-- topic chart (w-chart): PR #62 is open -->\n<!-- parent theme -->\nIts own PR.', 2_000),
      at('<!-- topic theme: and the docs -->\nDone.', 3_000), // the parent the newer again, not w-chart's
    ];
    events = [ev(3, 'worker_status', { text: 'done', agent: 'w-chart', topic: 'chart' })];
    await show(shared, PANE);
    const dotted = [...document.querySelectorAll<HTMLElement>('#topics-pane [data-topic-new]')];
    assert.deepEqual(
      dotted.map((e) => e.closest<HTMLElement>('[data-pick]')!.dataset.pick),
      ['chart'],
    );
    store.view.deskMode = true;
    store.view.activePaneId = 'hl:personal';
    await fire(() => openWorker('w-chart', 'personal'));
    assert.equal(store.topic?.slug, 'chart');
  });

  it("is a link on its parent's view with its latest summary, not its posts; its own has one back", async () => {
    await show(FAMILY, PANE);
    assert.equal(links(), null, 'none over the whole chat');
    await fire(() => setTopic('personal', 'theme'));
    const text = (): string[] => [...links()!.querySelectorAll('button')].map((e) => e.textContent!);
    assert.equal(links()!.getAttribute('aria-label'), 'Branches');
    assert.ok(
      text().length === 2 &&
        text()[0].startsWith('↳# chartCI is green') &&
        text()[1].startsWith('↳# theme-menuA or B?'),
      text().join(),
    );
    assert.deepEqual(shown(), ['Merged.', '— 4 messages in other topics —']);

    await fire(() => links()!.querySelector<HTMLElement>('[data-pick="chart"]')!.click());
    assert.deepEqual(store.topic, { desk: 'personal', slug: 'chart' });
    assert.equal(links()!.getAttribute('aria-label'), 'Branched from');
    assert.ok(text().length === 1 && text()[0].startsWith('↰# theme#57 merged'), text().join());

    await fire(() => links()!.querySelector<HTMLElement>('[data-pick="theme"]')!.click());
    assert.equal(store.topic!.slug, 'theme');
    await fire(() => setTopic('personal', 'deps'));
    assert.equal(links(), null, 'none for a topic on its own');
  });

  it('moves, its earlier posts too, to the parent a later post names, and out at its own slug', async () => {
    await show(FAMILY, PANE);
    await act(async () => log!.append([at('<!-- topic chart: moved -->\n<!-- parent deps -->\nx', 4_000)]));
    assert.deepEqual(paneRows(), ['deps', 'chart < deps', 'theme-menu < deps', 'theme']);
    await act(async () => log!.append([at('<!-- topic chart: alone -->\n<!-- parent chart -->\nx', 5_000)]));
    assert.deepEqual(paneRows(), ['chart', 'theme-menu < chart', 'deps', 'theme']);
  });

  it("stands on its own until its parent's first post comes", async () => {
    await show(FAMILY.slice(1, 3), PANE);
    assert.deepEqual(paneRows(), ['deps', 'chart']);
    await act(async () => log!.append([at('<!-- topic theme: back -->\nx', 1_500)]));
    assert.deepEqual(paneRows(), ['deps', 'theme', 'chart < theme']);
  });

  it('keeps a parent, and a link to one, older than the part of the chat loaded', async () => {
    whole = [
      { slug: 'theme', summary: '#57 merged', last: 1_000, workers: [], parent: '' },
      { slug: 'chart', summary: 'PR #62 is open', last: 2_600, workers: [], parent: 'theme' },
      { slug: 'legend', summary: 'done', last: 1_200, workers: [], parent: 'chart' },
      { slug: 'deps', summary: '', last: 3_000, workers: [], parent: 'theme' },
    ];
    // the tail: chart's post names no parent, deps' takes it out of the family since
    await show([FAMILY[4], at('<!-- topic deps: up to date -->\n<!-- parent deps -->\nDone.', 3_000)], PANE);
    assert.deepEqual(paneRows(), ['deps', 'theme', 'chart < theme', 'legend < theme']);
    await fire(() => setTopic('personal', 'chart'));
    assert.ok(links()!.textContent!.startsWith('↰# theme#57 merged'));
  });
});
