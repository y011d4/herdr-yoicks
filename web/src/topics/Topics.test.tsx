// @vitest-environment happy-dom
// A Desk's chat by topic (topics/Topics.tsx, chat/ChatLog.tsx): a tagged post's chips, the chat filtered to one in place,
// the bar over it, a PC's right pane (Topics ▾ while it is folded) and a phone's sheet, a pill on the time of those updated
// since the user last looked (the Desk's activity log). The recorded State: personal runs (hl:personal), its account's p3 is
// w-review (done).

import assert from 'node:assert/strict';
import { act, type ReactNode, useState } from 'react';
import { afterEach, beforeEach, describe, it, onTestFinished, vi } from 'vitest';
import { state as recorded } from '../../test/contract.gen.ts';
import { fakeMedia, fire, render } from '../../test/render.ts';
import { openTopic, openWorker } from '../app/nav.ts';
import { createChatLog } from '../chat/ChatLog.tsx';
import { showTodoSource } from '../chat/Message.tsx';
import type { ChatLog } from '../chat/pane-view.ts';
import '../chat/post-keys.ts';
import { DeskDrawer } from '../desk/DeskDrawer.tsx';
import { deskSheet } from '../desk/DeskPanel.tsx';
import { DESKTOP_QUERY } from '../shared/composer-keys.ts';
import { clearToasts, getToasts } from '../shared/notify.ts';
import { setAppState, setTopic, store } from '../shared/store.ts';
import { topicColor, topicCss } from '../shared/topic-colors.ts';
import { WIDE_QUERY } from '../theme.ts';
import { quoteLine } from '../transcript/quotes.ts';
import type { TimelineItem } from '../transcript.ts';
import type { ActivityEvent, AppState, DeskTopic } from '../types.ts';
import { readActivity } from './activity.ts';
import {
  BranchedFrom,
  setTopicsFolded,
  TopicBar,
  TopicMark,
  TopicSheet,
  TopicsButton,
  TopicsMenu,
  TopicsPane,
  topicList,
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
// the Desk's topics from its whole transcript (GET …/topics), the posts of each (GET …/topics/:slug[,:slug…], several's in
// their times' order), and the slugs asked for
let whole: DeskTopic[] = [];
let older: Record<string, TimelineItem[]> = {};
let reads: string[] = [];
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
// each agent's status dot in it, in their order: `<` one with no name before it (sel: what the name is in), else `>`
const statuses = (el: ParentNode, sel: string): string[] =>
  [...el.querySelectorAll<HTMLElement>('.status-dot')].map((d) => {
    const after = [...el.querySelectorAll(sel)].some((n) => n.compareDocumentPosition(d) & 4 /* FOLLOWING */);
    return `${after ? '>' : '<'} ${d.dataset.status}`;
  });
// the chat's rows: a run of one topic's items (data-topic-run) its items, under its name
const flat = (el: Element): Element[] =>
  [...el.children]
    .flatMap((e) => (e.hasAttribute('data-topic-run') ? [...e.children].slice(1) : [e]))
    .flatMap((e) => (e.hasAttribute('data-post') ? [...e.children] : [e]));
// what the chat shows of its items, the lines between them, by their words
const shown = (): string[] =>
  flat(chat).flatMap((e) =>
    e.classList.contains('chat-gap')
      ? [`— ${e.textContent} —`]
      : e.matches('.chat-item')
        ? [(e.matches('.chat-notice') ? e : e.querySelector('.chat-md'))?.textContent ?? '']
        : e.hasAttribute('data-topic-pending')
          ? ['(pending)']
          : e.matches('[data-action="topic-newer"]')
            ? [`— ${e.textContent} —`]
            : [],
  );
const escape = (on: EventTarget = document): Promise<void> =>
  fire(() => on.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
const IMG = { desk: 'personal', slug: 'img' };

beforeEach(async () => {
  fakeMedia(WIDE_QUERY, true);
  clearToasts(); // an earlier test's would go, 4 s on, in the middle of a later one
  setAppState(withSeen(1));
  events = [];
  seenPosts = [];
  whole = [];
  older = {};
  reads = [];
  held = Promise.resolve();
  heldList = Promise.resolve();
  vi.stubGlobal('fetch', (url: string, init?: RequestInit) => {
    if (url.endsWith('/api/orchestrators/personal/activity'))
      return Promise.resolve({ ok: true, status: 200, json: async () => ({ events, more: false }) });
    if (url.endsWith('/activity/seen')) seenPosts.push(JSON.parse(String(init?.body)));
    if (url.endsWith('/api/orchestrators/personal/topics'))
      return heldList.then(() => ({ ok: true, status: 200, json: async () => ({ topics: whole }) }));
    const slugs = /\/api\/orchestrators\/personal\/topics\/([^/]+)$/.exec(url)?.[1];
    if (slugs) {
      reads.push(slugs);
      const items = slugs.split(',').flatMap((s) => older[s] ?? []);
      items.sort((x, y) => x.ts! - y.ts!);
      return held.then(() => ({ ok: true, status: 200, json: async () => ({ items }) }));
    }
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
    const both = flat(chat).find((e) => e.matches('.chat-assistant') && e.textContent!.includes('Both.'))!;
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

      it("says in words that only its topic shows, how many of the chat's items, and what its button does", () =>
        assert.equal($(bar, '[data-topic-bar]')!.textContent, 'Only # img5 of 7 messagesShow all'));

      it("is filled with its topic's color, and frames the chat in it, until all shows again", async () => {
        const css = topicCss('img');
        assert.ok($(bar, '[data-topic-bar]')!.getAttribute('style')!.includes(css));
        const frame = (): string | false =>
          chat.hasAttribute('data-topic-on') && chat.style.getPropertyValue('--topic');
        assert.equal(frame(), css);
        await fire(() => setTopic('personal', 'w-docs'));
        assert.equal(frame(), topicCss('w-docs'), 'the one picked next');
        await fire(() => setTopic('personal', null));
        assert.equal(frame(), false);
      });

      it('tells a screen reader both changes, in the same region', async () => {
        const said = $(bar, '[role="status"]')!;
        assert.equal(said.textContent, 'Showing only the topic img');
        await fire(() => setTopic('personal', null));
        assert.equal(said.textContent, 'Showing the whole chat');
        await fire(() => setTopic('personal', 'w-docs'));
        assert.ok(said.isConnected);
        assert.equal(said.textContent, 'Showing only the topic w-docs');
      });

      it("opens a phone's list of topics at a tap on its topic", async () => {
        fakeMedia(WIDE_QUERY, false);
        const phone = await draw(<TopicBar desk="personal" />);
        await fire(() => $(phone, '[data-topic-bar] [aria-haspopup="dialog"]')!.click());
        assert.equal(topicList.get()?.name, 'personal');
        await fire(() => topicList.close());
      });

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

  it('says at its end how many newer ones it hides, and in which topic: a tap shows all', async () => {
    await fire(() => setTopic('personal', 'w-docs'));
    const post = (tag: string): Promise<void> => act(async () => log!.append([a(`<!-- topic ${tag} -->\nNew.`)]));
    await post('img: merged'); // "one more thing" with it, by its answer
    assert.deepEqual(shown().slice(-2), ['A race.', '— 2 newer in # img · Show all —']);
    assert.equal(mark($(chat, '[data-action="topic-newer"]')!), topicColor('img'));
    await post('deps: up to date');
    assert.equal(shown().at(-1), '— 3 newer in other topics · Show all —', 'of several, none named');
    await fire(() => $(chat, '[data-action="topic-newer"]')!.click());
    assert.equal(store.topic, null);
  });

  it("counts no interrupt drawn as its message's own mark", async () => {
    const two = [u('both?'), a('<!-- topic img: x -->\nOne.'), a('<!-- topic w-docs: y -->\nTwo.')];
    await act(async () => log!.reset([...two, u('[Request interrupted by user]')]));
    await fire(() => setTopic('personal', 'w-docs'));
    assert.equal(shown().at(-1), 'Two.');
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
    assert.equal(button()!.getAttribute('aria-label'), 'Topics and pages, 1 updated since you last looked');
  });

  it('dots on its sheet those updated since the last look', async () => {
    await fire(() => topicList.open('personal'));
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

  it('marks on its sheet the topic on show', async () => {
    const current = (): (string | undefined)[] =>
      rows().flatMap((e) => (e.getAttribute('aria-current') === 'true' ? e.dataset.action : []));
    await fire(() => topicList.open('personal'));
    assert.deepEqual(current(), [], 'none while all shows');
    await fire(() => setTopic('personal', 'w-docs'));
    assert.deepEqual(current(), ['topic-w-docs']);
    await fire(() => topicList.close());
  });

  it('counts nothing once nothing is new', async () => {
    await fire(() => setAppState(withSeen(3)));
    assert.ok($(bar, '[data-topics-new]') === null && button()!.getAttribute('aria-label') === 'Topics and pages');
  });

  it("closes as the other drawer, the Desks', on every tab: by a ✕ named Close at its top, nothing under the tabs", async () => {
    await draw(<DeskDrawer desk="personal" dot={null} />);
    for (const [sheet, drawer] of [
      [deskSheet, '[data-desk-drawer]'],
      [topicList, '[data-topic-sheet]'],
    ] as const) {
      await fire(() => sheet.open('personal'));
      for (const tab of [0, 1]) {
        await fire(() => document.querySelectorAll<HTMLElement>(`${drawer} [role="tab"]`)[tab].click());
        const buttons = [...document.querySelectorAll<HTMLElement>(`${drawer} button`)];
        const names = buttons.map((b) => b.getAttribute('aria-label') ?? b.textContent!);
        assert.deepEqual(
          [names[0], names.filter((n) => /close|cancel/i.test(n)), buttons.at(-1)!.role],
          ['Close', ['Close'], 'tab'],
          `${drawer}, tab ${tab}`,
        );
      }
      await fire(() => sheet.close());
    }
  });

  it("isn't there on a PC, whose pane has them", async () => {
    await setWide(true);
    assert.ok(button() === null);
  });

  describe('on a history entry of its own', () => {
    const sheet = (): HTMLElement | null => $(document.body, '[data-topic-sheet]');
    const marked = (): boolean => history.state?.topicSheet !== undefined;
    const onDesk = (): boolean => history.state?.desk === desk; // its entry on top, and no other: the next Back leaves it
    const pick = (sel: string): Promise<void> => fire(() => $(sheet()!, sel)!.click());
    let len: number;
    let desk: number; // its entry's own mark: the test before has one too
    beforeEach(async () => {
      desk = Math.random();
      history.pushState({ desk }, ''); // the Desk's: none ahead of it
      len = history.length;
      await fire(() => button()!.click());
      assert.ok(sheet() && marked() && history.length === len + 1, 'open, on its entry');
    });

    it('closes by Back, the Desk staying, and the close is the look', async () => {
      const at = location.href;
      history.back();
      await settle();
      assert.ok(!sheet() && onDesk() && location.href === at);
      assert.deepEqual(seenPosts, [{ id: 3 }]);
    });

    it.each(['#btn-topic-sheet-close', '[data-action="topic-img"]'])(
      'takes its entry back off, closed by %s',
      async (sel) => {
        await pick(sel);
        await settle();
        assert.ok(!sheet() && onDesk());
      },
    );

    it('goes with its Desk, its entry too', async () => {
      await unmounts.pop()!();
      await settle();
      assert.ok(onDesk());
    });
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

    it("reads a row's name, its time, if it was updated, then its worker's status, none for one that ended", () => {
      const row = (slug: string): HTMLElement => $(p, `#topics-pane [data-pick="${slug}"]`)!;
      assert.match(row('img').textContent!, /^# img[^,]+, updated since you last looked, donePR #1 is openw-review$/);
      assert.match(row('w-docs').textContent!, /^# w-docs[^,]+found itw-docs$/);
      assert.deepEqual(
        ['img', 'w-docs'].map((s) => statuses(row(s), '[data-topic-mark] + *')),
        [['> done'], []],
      );
    });

    it('has the status of each of several workers after its name too, a ring for one that ended', async () => {
      await act(async () => log!.append([a('<!-- topic img (w-gone): and the docs -->\nOn it.')]));
      await settle();
      assert.deepEqual(statuses($(p, '#topics-pane [data-pick="img"]')!, '[title="w-review"] > .truncate'), [
        '< done', // the row's own, at the end of its first line
        '> done',
        '> stopped',
      ]);
      assert.ok($(p, '[data-pick="img"]')!.textContent!.includes(', w-review doneand the docs'), 'whose it is, said');
    });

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
    assert.deepEqual(shown(), ['Found.', '— 2 newer in # img · Show all —']);
    assert.equal(chat.querySelector('[data-topic-run]')?.getAttribute('data-topic-run'), 'old-research');
    assert.deepEqual(texts(chat, '.chat-thread [data-topic]'), [], 'no chip: its run names it');
    assert.equal($(p, '[data-topic-bar]')!.textContent, 'Only # old-research1 of 3 messagesShow all');
  });

  it('frames the chat in the color an older topic gets with its first post in the tail', async () => {
    const slug = Array.from({ length: 200 }, (_, i) => `o${i}`).find((s) => topicColor(s) === topicColor('img'))!;
    const was = topicCss(slug);
    whole = [{ slug, summary: '', last: 1_000, workers: [], parent: '' }];
    await act(async () => log!.reset(TAIL));
    await settle();
    await fire(() => setTopic('personal', slug));
    assert.equal(chat.style.getPropertyValue('--topic'), was, "its hash's");
    await act(async () => log!.append([at(`<!-- topic ${slug}: x -->\nNew.`, 6_000)]));
    assert.notEqual(topicCss(slug), was);
    assert.equal(chat.style.getPropertyValue('--topic'), topicCss(slug), "its bar's");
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
    assert.deepEqual(shown(), ['Found.', '— 2 newer in # img · Show all —'], 'not gone while it is read again');
    release();
    await settle();
    assert.deepEqual(shown(), ['Found.', 'More.', '— 2 newer in # img · Show all —']);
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
    await fire(() => openTopic('personal', 'old-research'));
    release();
    await settle();
    assert.deepEqual([store.topic, getToasts()], [{ desk: 'personal', slug: 'old-research' }, []]);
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
    await fire(() => openTopic('personal', 'old-research'));
    await settle();
    assert.deepEqual([store.topic, getToasts()], [{ desk: 'personal', slug: 'old-research' }, []]);
    assert.deepEqual(shown(), ['Found.', '— 2 newer in # img · Show all —']);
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
  // each topic of the list on show, the one it is under (its bar says so: `<`, in that one's color), + for one with branches
  const under = (sel: string, slug: (e: HTMLElement) => string | undefined): string[] =>
    [...document.querySelectorAll<HTMLElement>(sel)].map((e) => {
      const up = $(e, '[data-under]')?.dataset.under;
      const tie = $(e, '[data-topic-tie]');
      assert.equal(tie?.getAttribute('aria-label') ?? undefined, up && `Branch of ${up}`);
      if (tie) assert.ok(tie.getAttribute('style')!.includes(topicCss(up ?? slug(e)!)), tie.outerHTML);
      return slug(e)! + (up ? ` < ${up}` : tie ? ' +' : '');
    });
  // the names over the chat's runs of one topic's messages
  const runs = (): string[] =>
    [...chat.querySelectorAll<HTMLElement>('[data-topic-run]')].map((e) => e.dataset.topicRun!);
  // the rows with a pill, `› theme` the line under theme's that opens its branches
  const dotted = (): string[] =>
    [...document.querySelectorAll<HTMLElement>('#topics-pane [data-topic-new]')].map(
      (e) =>
        e.closest<HTMLElement>('[data-pick]')?.dataset.pick ??
        `› ${e.closest<HTMLElement>('[data-branches]')!.dataset.branches}`,
    );
  const line = (slug: string): HTMLElement =>
    document.querySelector(`[data-branches="${slug}"]`)!.closest<HTMLElement>('[aria-expanded]')!;
  const tapLine = (slug: string): Promise<void> => fire(() => line(slug).click());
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
      <BranchedFrom desk="personal" />
      <TopicsPane desk="personal" covered={false} />
    </>
  );
  afterEach(async () => {
    whole = [];
    await act(async () => log!.reset(CHAT));
    await settle();
  });

  it('is tied to its parent by a bar in the pane, the branches newest first, its line never in the chat', async () => {
    await show(FAMILY, PANE);
    await tapLine('theme');
    assert.deepEqual(paneRows(), ['deps', 'theme +', 'chart < theme', 'theme-menu < theme']);
    assert.ok(!chat.textContent!.includes('parent') && !chat.innerHTML.includes('<!--'), chat.textContent!);
  });

  it('is tied to its parent by a bar in Topics ▾', async () => {
    setTopicsFolded(true);
    await show(FAMILY, <TopicsMenu desk="personal" />);
    await fire(() => document.querySelector<HTMLElement>('[data-action="topics"]')!.click());
    const rows = (): string[] => under('[data-topics] [data-pick]', (e) => e.dataset.pick);
    assert.deepEqual(rows(), ['deps', 'theme +']);
    await tapLine('theme');
    assert.deepEqual(rows(), ['deps', 'theme +', 'chart < theme', 'theme-menu < theme']);
    assert.equal(store.topic, null, 'opened, not picked');
  });

  it("is tied to its parent by a bar in a phone's sheet", async () => {
    fakeMedia(WIDE_QUERY, false);
    await show(FAMILY, <TopicSheet desk="personal" />);
    await fire(() => topicList.open('personal'));
    const rows = (): string[] => under('[data-topic-sheet] [data-action^="topic-"]', (e) => e.dataset.action!.slice(6));
    assert.deepEqual([rows(), line('theme').getAttribute('aria-expanded')], [['deps', 'theme +'], 'false']);
    await tapLine('theme');
    assert.deepEqual(rows(), ['deps', 'theme +', 'chart < theme', 'theme-menu < theme'], 'the sheet still there');
    assert.deepEqual([store.topic, line('theme').getAttribute('aria-expanded')], [null, 'true']);
    await fire(() => topicList.close());
  });

  it("is shut under its topic's line until that topic, or it, is picked: another picked, or none, shuts it", async () => {
    await show([...FAMILY, at('<!-- topic lint: on -->\n<!-- parent deps -->\nx', 500)], PANE);
    const pick = (slug: string): Promise<void> =>
      fire(() => $(document, `#topics-pane [data-pick="${slug}"]`)!.click());
    const shut = ['deps +', 'theme +'];
    assert.deepEqual(paneRows(), shut);
    await pick('theme');
    assert.deepEqual(paneRows(), ['deps +', 'theme +', 'chart < theme', 'theme-menu < theme']);
    await pick('deps');
    assert.deepEqual(paneRows(), ['deps +', 'lint < deps', 'theme +']);
    await pick('deps');
    assert.deepEqual([store.topic, paneRows()], [null, shut]);
    await fire(() => openTopic('personal', 'chart')); // (a tap on its name elsewhere)
    assert.deepEqual(paneRows(), ['deps +', 'theme +', 'chart < theme', 'theme-menu < theme']);
    assert.equal($(document, '#topics-pane [data-pick="chart"]')!.getAttribute('aria-current'), 'true');
  });

  it("opens and shuts at its topic's line, the filter as it was, until the next pick; on show itself, it stays", async () => {
    await show([...FAMILY, at('<!-- topic lint: on -->\n<!-- parent deps -->\nx', 500)], PANE);
    await fire(() => setTopic('personal', 'chart'));
    await tapLine('deps');
    assert.deepEqual(paneRows(), ['deps +', 'lint < deps', 'theme +', 'chart < theme', 'theme-menu < theme']);
    await tapLine('theme');
    assert.deepEqual(paneRows(), ['deps +', 'lint < deps', 'theme +', 'chart < theme']);
    assert.deepEqual([store.topic?.slug, line('theme').getAttribute('aria-expanded')], ['chart', 'false']);
    await fire(() => openTopic('personal', 'chart'));
    assert.deepEqual(paneRows(), ['deps +', 'theme +', 'chart < theme', 'theme-menu < theme'], 'picked again');
    await fire(() => setTopic('personal', null));
    assert.deepEqual(paneRows(), ['deps +', 'theme +']);
  });

  it('is shut again as the user comes back from another Desk', async () => {
    let go = (_: string): void => {};
    const Pane = () => {
      const [desk, setDesk] = useState('personal');
      go = setDesk;
      return <TopicsPane desk={desk} covered={false} />;
    };
    await show(FAMILY, <Pane />);
    await tapLine('theme');
    await fire(() => go('work'));
    await fire(() => go('personal'));
    assert.deepEqual(paneRows(), ['deps', 'theme +']);
  });

  it("says on its topic's line, shut, how many there are, the news and the workers' statuses among them", async () => {
    events = [ev(3, 'worker_status', { text: 'done', agent: 'w-review', topic: 'chart' })];
    await show([...FAMILY, at('<!-- topic chart (w-review): CI is green -->\nx', 2_700)], PANE);
    assert.match(
      line('theme').textContent!,
      /^›2 branches of theme[^,]+, updated since you last looked, w-review done$/,
    );
    assert.deepEqual([dotted(), statuses(line('theme'), '.sr-only')], [['› theme'], ['> done']]);
    await tapLine('theme');
    assert.equal(line('theme').textContent, '▾2 branches of theme', 'each on its own row now');
    assert.deepEqual(dotted(), ['chart']);
  });

  it("passes the focus on to its topic's row as it goes with it", async () => {
    await show(FAMILY, PANE);
    await fire(() => setTopic('personal', 'chart'));
    $(document, '#topics-pane [data-pick="chart"]')!.focus();
    await escape();
    assert.deepEqual([store.topic, paneRows()], [null, ['deps', 'theme +']]);
    assert.equal((document.activeElement as HTMLElement).dataset.pick, 'theme');
  });

  it('takes its family up with its news, the dot on it alone', async () => {
    events = [ev(3, 'worker_status', { text: 'done', agent: 'w-chart' })];
    await show(FAMILY, PANE);
    await tapLine('theme');
    assert.deepEqual(paneRows(), ['theme +', 'chart < theme', 'theme-menu < theme', 'deps']);
    assert.deepEqual(dotted(), ['chart']);
  });

  it("dots, of topics that share a worker, the one an event names; a tap on the worker's name opens its latest", async () => {
    const shared = [
      at('<!-- topic theme (w-chart): #57 merged -->\nMerged.', 1_000),
      at('<!-- topic chart (w-chart): PR #62 is open -->\n<!-- parent theme -->\nIts own PR.', 2_000),
      at('<!-- topic theme: and the docs -->\nDone.', 3_000), // the parent the newer again, not w-chart's
    ];
    events = [ev(3, 'worker_status', { text: 'done', agent: 'w-chart', topic: 'chart' })];
    await show(shared, PANE);
    await tapLine('theme');
    assert.deepEqual(dotted(), ['chart']);
    store.view.deskMode = true;
    store.view.activePaneId = 'hl:personal';
    await fire(() => openWorker('w-chart', 'personal'));
    assert.equal(store.topic?.slug, 'chart');
  });

  it("has its posts in its parent's view, each run under its name, in the order they came; its own view is it alone", async () => {
    await show(FAMILY, PANE);
    assert.equal(links(), null, 'none over the whole chat');
    await fire(() => openTopic('personal', 'theme')); // (as a to-do item's topic does)
    assert.deepEqual(shown(), ['Merged.', 'Its own PR.', '— 1 message in other topics —', 'Pick one.', 'Green.']);
    assert.deepEqual(runs(), ['theme', 'chart', 'theme-menu', 'chart']);
    assert.equal($(document, '[data-topic-bar]')!.textContent, 'Only # theme+ 2 branches · 4 of 5 messagesShow all');
    assert.equal(links(), null, 'no link to what is on show');

    await fire(() => $(chat, '[data-topic-run] > [data-topic="theme-menu"]')!.click());
    assert.deepEqual(store.topic, { desk: 'personal', slug: 'theme-menu' });
    assert.deepEqual(shown(), ['— 3 messages in other topics —', 'Pick one.', '— 1 newer in # chart · Show all —']);
    assert.equal(links()!.getAttribute('aria-label'), 'Branched from');
    assert.ok(links()!.textContent!.startsWith('↰# theme#57 merged'), links()!.textContent!);

    await fire(() => $(links()!, '[data-pick="theme"]')!.click());
    assert.equal(store.topic!.slug, 'theme');
    await fire(() => setTopic('personal', 'deps'));
    assert.equal(links(), null, 'none for a topic on its own');
    assert.equal($(document, '[data-topic-bar]')!.textContent, 'Only # deps1 of 5 messagesShow all');
  });

  it('is looked at with its parent, on this device alone; opening it looks at neither its parent nor its sibling', async () => {
    setAppState(withSeen(1, 5));
    events = [
      ev(5, 'worker_status', { text: 'done', topic: 'deps' }),
      ev(4, 'worker_status', { text: 'done', topic: 'theme-menu' }),
      ev(3, 'worker_status', { text: 'done', topic: 'chart' }),
      ev(2, 'worker_status', { text: 'done', topic: 'theme' }),
    ];
    await show(FAMILY, PANE);
    assert.deepEqual(dotted(), ['deps', 'theme', '› theme']);
    await fire(() => setTopic('personal', 'chart'));
    await settle();
    assert.deepEqual(dotted(), ['deps', 'theme', 'theme-menu']);
    assert.match(links()!.textContent!, /^↰# theme.*, updated since you last looked$/, 'its link back says so too');
    await fire(() => setTopic('personal', 'theme'));
    await settle();
    assert.deepEqual(dotted(), ['deps']);
    assert.deepEqual(seenPosts, [], "the Desk's own mark stays");
  });

  it("goes by j and k in its parent's view, past the other topics' posts", async () => {
    fakeMedia(DESKTOP_QUERY, true);
    location.hash = '#/desk/personal';
    const screen = document.body.appendChild(Object.assign(document.createElement('div'), { id: 'screen' }));
    screen.append(chat);
    chat.id = 'chat-log';
    onTestFinished(() => screen.remove());
    await show(FAMILY, PANE);
    await fire(() => setTopic('personal', 'theme'));
    const at: string[] = [];
    for (const key of ['j', 'k', 'k', 'k', 'k', 'j']) {
      document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
      at.push(document.activeElement!.querySelector('.chat-md')!.textContent!);
    }
    assert.deepEqual(at, ['Green.', 'Pick one.', 'Its own PR.', 'Merged.', 'Merged.', 'Its own PR.']);
  });

  it('moves, its earlier posts too, to the parent a later post names, and out at its own slug', async () => {
    await show(FAMILY, PANE);
    await act(async () => log!.append([at('<!-- topic chart: moved -->\n<!-- parent deps -->\nx', 4_000)]));
    await tapLine('deps');
    assert.deepEqual(paneRows(), ['deps +', 'chart < deps', 'theme-menu < deps', 'theme']);
    await act(async () => log!.append([at('<!-- topic chart: alone -->\n<!-- parent chart -->\nx', 5_000)]));
    await tapLine('chart');
    assert.deepEqual(paneRows(), ['chart +', 'theme-menu < chart', 'deps', 'theme']);
  });

  it("comes into its parent's open view and leaves it as a post moves it; open itself, it stays on show, its link its parent", async () => {
    await show(FAMILY, PANE);
    await fire(() => setTopic('personal', 'theme'));
    await act(async () => log!.append([at('<!-- topic deps: moved -->\n<!-- parent theme -->\nIn.', 4_000)]));
    assert.deepEqual(shown(), ['Merged.', 'Its own PR.', 'Done.', 'Pick one.', 'Green.', 'In.']);
    await act(async () => log!.append([at('<!-- topic chart: alone -->\n<!-- parent chart -->\nOut.', 5_000)]));
    // (theme-menu names chart: under it now)
    assert.deepEqual(shown(), [
      'Merged.',
      '— 1 message in other topics —',
      'Done.',
      '— 2 messages in other topics —',
      'In.',
      '— 1 newer in # chart · Show all —',
    ]);

    await fire(() => setTopic('personal', 'chart'));
    assert.equal(links(), null);
    assert.deepEqual(runs(), ['chart', 'theme-menu', 'chart', 'chart']);
    await act(async () => log!.append([at('<!-- topic chart: back -->\n<!-- parent deps -->\nBack.', 6_000)]));
    assert.equal(store.topic!.slug, 'chart');
    assert.deepEqual([...new Set(runs())], ['chart'], 'a branch now, its own one beside it');
    assert.ok(links()!.textContent!.startsWith('↰# theme'), links()!.textContent!);
  });

  it("stands on its own until its parent's first post comes", async () => {
    await show(FAMILY.slice(1, 3), PANE);
    assert.deepEqual(paneRows(), ['deps', 'chart']);
    await act(async () => log!.append([at('<!-- topic theme: back -->\nx', 1_500)]));
    await tapLine('theme');
    assert.deepEqual(paneRows(), ['deps', 'theme +', 'chart < theme']);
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
    await tapLine('theme');
    assert.deepEqual(paneRows(), ['deps', 'theme +', 'chart < theme', 'legend < theme']);
    await fire(() => setTopic('personal', 'chart'));
    assert.ok(links()!.textContent!.startsWith('↰# theme#57 merged'));
  });

  describe('older than the part of the chat loaded, its parent open', () => {
    const TAIL = [
      at('<!-- topic chart (w-chart): CI is green -->\nGreen.', 4_000),
      at('<!-- topic deps: x -->\nDone.', 5_000),
    ];
    beforeEach(async () => {
      whole = [
        { slug: 'theme', summary: '#57 merged', last: 3_000, workers: [], parent: '' },
        { slug: 'chart', summary: 'CI is green', last: 4_000, workers: ['w-chart'], parent: 'theme' },
        { slug: 'deps', summary: 'x', last: 5_000, workers: [], parent: '' },
      ];
      older = {
        theme: [
          at('<!-- topic theme: a toggle -->\nOld.', 1_000),
          at('<!-- topic theme: #57 merged -->\nMerged.', 3_000),
        ],
        chart: [at('<!-- topic chart (w-chart): on it -->\n<!-- parent theme -->\nIts own PR.', 2_000), TAIL[0]],
        deps: [at('<!-- topic deps: y -->\nBefore.', 2_500), TAIL[1]],
      };
      await show(TAIL, PANE);
      await fire(() => setTopic('personal', 'theme'));
      await settle();
    });

    it('has its posts among its own, in one read, each run under its name', async () => {
      assert.deepEqual(shown(), ['Old.', 'Its own PR.', 'Merged.', 'Green.', '— 1 newer in # deps · Show all —']);
      assert.deepEqual(runs(), ['theme', 'chart', 'theme', 'chart']);
      assert.deepEqual(reads, ['chart,theme']);
      assert.deepEqual(texts(chat, '.chat-thread [data-topic]'), [], 'no chip: its run names it');
      store.view.deskMode = true;
      store.view.activePaneId = 'hl:personal';
      await fire(() => $(chat, '.chat-thread [data-agent="w-chart"]')!.click()); // the worker's name on it: its topic
      await settle();
      assert.deepEqual(
        [store.topic!.slug, shown(), reads.at(-1)],
        ['chart', ['Its own PR.', 'Green.', '— 1 newer in # deps · Show all —'], 'chart'],
      );
    });

    it('comes with its older posts as a post puts it there, the chat not taken to its end, and goes with them', async () => {
      const tops: number[] = [];
      Object.defineProperty(chat, 'scrollTop', { configurable: true, get: () => 0, set: (v: number) => tops.push(v) });
      await act(async () => log!.append([at('<!-- topic deps: moved -->\n<!-- parent theme -->\nIn.', 6_000)]));
      await settle();
      assert.deepEqual(shown(), ['Old.', 'Its own PR.', 'Before.', 'Merged.', 'Green.', 'Done.', 'In.']);
      let release = (): void => {};
      held = new Promise((r) => {
        release = r;
      });
      await act(async () => log!.append([at('<!-- topic chart: alone -->\n<!-- parent chart -->\nOut.', 7_000)]));
      const without = [
        'Old.',
        'Before.',
        'Merged.',
        '— 1 message in other topics —',
        'Done.',
        'In.',
        '— 1 newer in # chart · Show all —',
      ];
      assert.deepEqual(shown(), without, 'at once, before they are read again');
      release();
      await settle();
      assert.deepEqual(shown(), without);
      assert.deepEqual([reads, tops], [['chart,theme', 'chart,deps,theme', 'deps,theme'], []]);
    });

    it("doesn't take the chat to its end as its older posts are the first above the chat's own", async () => {
      older.theme = [];
      older.chart = [TAIL[0]];
      await show(TAIL, PANE);
      assert.deepEqual(shown(), ['Green.', '— 1 newer in # deps · Show all —'], 'none older read');
      const tops: number[] = [];
      Object.defineProperty(chat, 'scrollTop', { configurable: true, get: () => 0, set: (v: number) => tops.push(v) });
      await act(async () => log!.append([at('<!-- topic deps: moved -->\n<!-- parent theme -->\nIn.', 6_000)]));
      await settle();
      assert.deepEqual([shown(), tops], [['Before.', 'Green.', 'Done.', 'In.'], []]);
    });

    it('is read once with its siblings, however their order in the list changes', async () => {
      const post = (slug: string, ts: number, parent = ''): Promise<void> =>
        act(async () => log!.append([at(`<!-- topic ${slug}: x -->\n${parent}More.`, ts)]));
      await post('deps', 6_000, '<!-- parent theme -->\n');
      await settle();
      const orders: string[] = [];
      for (const [slug, ts] of [
        ['chart', 7_000],
        ['deps', 8_000],
        ['chart', 9_000],
      ] as const) {
        await post(slug, ts);
        await settle();
        orders.push(paneRows().join());
      }
      assert.equal(new Set(orders).size, 2, 'the two change places');
      assert.deepEqual(reads, ['chart,theme', 'chart,deps,theme']);
    });

    it('is not read as the chat goes', async () => {
      await act(async () => log!.destroy());
      await settle();
      assert.deepEqual(reads, ['chart,theme']);
      await act(async () => {
        log = createChatLog(chat, { desk: true, deskName: 'personal' });
        log.reset(TAIL);
      });
      await settle();
      assert.deepEqual([shown()[1], reads.at(-1)], ['Its own PR.', 'chart,theme'], 'read again as it is back');
    });

    it('is read for itself, its parent open before it with nothing of its own to read', async () => {
      whole = [{ slug: 'chart', summary: 'CI is green', last: 4_000, workers: ['w-chart'], parent: 'theme' }];
      await show([...TAIL, at('<!-- topic theme: only now -->\nNew.', 6_000)], PANE);
      assert.deepEqual(shown(), ['Its own PR.', 'Green.', '— 1 message in other topics —', 'New.']);
      await fire(() => setTopic('personal', 'chart'));
      await settle();
      assert.deepEqual(shown(), ['Its own PR.', 'Green.', '— 2 newer in other topics · Show all —']);
    });

    it("goes with a Clear, its parent's posts too, though the new session has a topic of its name", async () => {
      whole = [{ slug: 'chart', summary: 'anew', last: 9_000, workers: [], parent: '' }];
      older = {};
      await show([at('<!-- topic chart: anew -->\nAnew.', 9_000)], PANE);
      assert.deepEqual(shown(), ['— 1 newer in # chart · Show all —']);
    });

    it('takes no chat to its end coming under a topic the bridge had nothing of', async () => {
      await act(async () => log!.append([at('<!-- topic fresh: x -->\nFresh.', 6_000)]));
      await fire(() => setTopic('personal', 'fresh'));
      await settle();
      const tops: number[] = [];
      Object.defineProperty(chat, 'scrollTop', { configurable: true, get: () => 0, set: (v: number) => tops.push(v) });
      await act(async () => log!.append([at('<!-- topic deps: moved -->\n<!-- parent fresh -->\nIn.', 7_000)]));
      await settle();
      assert.deepEqual([shown(), tops], [['Before.', '— 1 message in other topics —', 'Done.', 'Fresh.', 'In.'], []]);
    });

    it("keeps each older post's own element as a branch's come between them", async () => {
      const post = (words: string): HTMLElement =>
        [...chat.querySelectorAll<HTMLElement>('.chat-assistant')].find((e) => e.textContent!.includes(words))!;
      const merged = post('Merged.');
      await act(async () => log!.append([at('<!-- topic deps: moved -->\n<!-- parent theme -->\nIn.', 6_000)]));
      await settle();
      assert.ok(shown().includes('Before.'));
      assert.ok(post('Merged.') === merged, 'the same element, what is open on it staying');
    });

    it('is read again at the next message where a read failed', async () => {
      held = Promise.reject(new Error('offline'));
      held.catch(() => {});
      await act(async () => log!.append([at('<!-- topic deps: moved -->\n<!-- parent theme -->\nIn.', 6_000)]));
      await settle();
      assert.deepEqual(shown(), ['Old.', 'Its own PR.', 'Merged.', 'Green.', 'Done.', 'In.'], 'what was read stays');
      held = Promise.resolve();
      await act(async () => log!.append([at('<!-- topic deps: moved -->\nMore.', 7_000)]));
      await settle();
      assert.deepEqual(shown(), ['Old.', 'Its own PR.', 'Before.', 'Merged.', 'Green.', 'Done.', 'In.', 'More.']);
    });
  });
});
