// @vitest-environment happy-dom
// A Desk's chat by topic (topics/Topics.tsx, chat/ChatLog.tsx): a tagged post's chips, the chat filtered to one in place (the
// rest a line per run, the user's message no answer has come to yet at its end), the bar over it, Show all and Escape,
// a PC's right pane (Topics ▾ while it is folded) and a phone's sheet (its topbar's Topics), last updated first, a dot on those updated since the
// user last looked (the Desk's activity log; in the pane, a topic picked on this device). The recorded State: personal runs
// (hl:personal), its account's p3 is w-review (done).
import { afterEach, beforeEach, describe, it, vi } from 'vitest';
import assert from 'node:assert/strict';
import { act } from 'react';
import { readActivity } from './activity.ts';
import { setAppState, setTopic, store } from '../shared/store.ts';
import { WIDE_QUERY } from '../theme.ts';
import { quoteLine, type TimelineItem } from '../transcript.ts';
import type { ChatLog } from '../chat/pane-view.ts';
import { createChatLog, showTodoSource } from '../chat/ChatLog.tsx';
import type { ActivityEvent, AppState } from '../types.ts';
import { setTopicsFolded, showTopicList, TopicBar, TopicsButton, TopicSheet, TopicsMenu, TopicsPane } from './Topics.tsx';
import { state as recorded } from '../../test/contract.gen.ts';
import { fakeMedia, fire, render } from '../../test/render.ts';

const settle = (): Promise<void> => act(async () => { await new Promise((r) => setTimeout(r, 0)); });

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

const ev = (id: number, kind: ActivityEvent['kind'], rest: Partial<ActivityEvent> = {}): ActivityEvent => ({ id, at: 1_000_000 + id * 60_000, kind,
  text: '', agent: null, url: null, detail: null, due: null, count: 1, since: null, notice: null, toolUse: null, topic: null, ...rest });
// newest first, as the bridge answers: img's worker blocked after the user's last look (1), the user's own tick on w-docs's
// item (no news), w-docs's report before that look
const EVENTS = [ev(3, 'worker_status', { text: 'blocked', agent: 'w-review' }), ev(2, 'todo_done', { text: 'x', agent: 'w-docs' }),
  ev(1, 'report', { text: 'found it', agent: 'w-docs', topic: 'w-docs' })];
let events: ActivityEvent[] = [];
let seenPosts: unknown[] = [];
/** the recorded State, personal's last look at its activity log `seen` */
function withSeen(seen: number): AppState {
  const s = structuredClone(recorded);
  s.orchestrators.find((o) => o.name === 'personal')!.activity = { last: 3, seen, seenAt: null };
  return s;
}

let log: ChatLog | null = null;
let chat: HTMLElement;
const unmounts: (() => Promise<void>)[] = [];
const $ = (el: ParentNode, sel: string): HTMLElement | null => el.querySelector<HTMLElement>(sel);
const texts = (el: ParentNode, sel: string): string[] => [...el.querySelectorAll<HTMLElement>(sel)].map((e) => e.textContent!.trim());
// what the chat shows of its items, the lines between them, by their words
const shown = (): string[] => [...chat.children].flatMap((e) => (e.classList.contains('chat-gap') ? [`— ${e.textContent} —`]
  : e.matches('.chat-item') ? [(e.matches('.chat-notice') ? e : e.querySelector('.chat-md'))?.textContent ?? ''] : e.hasAttribute('data-topic-pending') ? ['(pending)'] : []));

beforeEach(async () => {
  fakeMedia(WIDE_QUERY, true);
  setAppState(withSeen(1));
  events = [];
  seenPosts = [];
  vi.stubGlobal('fetch', (url: string, init?: RequestInit) => {
    if (url.endsWith('/api/orchestrators/personal/activity')) return Promise.resolve({ ok: true, status: 200, json: async () => ({ events, more: false }) });
    if (url.endsWith('/activity/seen')) seenPosts.push(JSON.parse(String(init?.body)));
    return Promise.resolve({ ok: true, status: 200, json: async () => ({ ok: true }) });
  });
  chat = document.body.appendChild(document.createElement('div'));
  await act(async () => { log = createChatLog(chat, { desk: true, deskName: 'personal' }); log.reset(CHAT); });
});
afterEach(async () => {
  for (const un of unmounts.splice(0)) await un();
  await act(async () => { log?.destroy(); await Promise.resolve(); });
  chat.remove();
  setTopicsFolded(false);
  localStorage.clear();
  setTopic('personal', null);
  store.view.deskMode = false;
  store.view.activePaneId = null;
  setAppState(null);
  vi.unstubAllGlobals();
});

describe('a Desk\'s chat by topic', () => {
  it('filters the chat in place from a post\'s chip: its items, a line per run of the rest, the unanswered message at its end', async () => {
    assert.deepEqual(texts(chat, '.chat-thread [data-topic]'), ['#img', '#img', '#w-docs'], 'a chip on each tagged post');
    assert.ok($(chat, '.chat-thread [data-agent="w-review"]'), 'its workers by name');
    const bar = await render(<TopicBar desk="personal" />);
    unmounts.push(bar.unmount);
    assert.equal(bar.container.textContent, '', 'no bar while it shows all');
    await fire(() => $(chat, '[data-topic="img"]')!.click());
    assert.deepEqual(store.topic, { desk: 'personal', slug: 'img' });
    assert.deepEqual(shown(), ['Add image paste.', 'Plan.', '[yoicks] started w-review (pane p3) in /src/a; delivered to w-review: go', 'It waits for CI.',
      '— 2 messages in other topics —', 'one more thing', '(pending)']);
    assert.equal($(bar.container, '[data-topic-bar]')!.textContent, 'Showing# imgw-review5 of 7Show all ×');
    // the line shows them, dimmed, and hides them again
    await fire(() => $(chat, '[data-action="topic-gap"]')!.click());
    assert.deepEqual(texts(chat, '[data-topic-peek] .chat-md'), ['Fix the flaky test.', 'A race.']);
    await fire(() => $(chat, '[data-action="topic-gap"]')!.click());
    assert.ok($(chat, '[data-topic-peek]') === null);
    // its chip again, Show all, Escape: the whole chat
    await fire(() => $(chat, '[data-topic="img"]')!.click());
    assert.equal(store.topic, null, 'its chip again');
    await fire(() => setTopic('personal', 'w-docs'));
    assert.deepEqual(shown(), ['— 4 messages in other topics —', 'Fix the flaky test.', 'A race.', 'one more thing', '(pending)']);
    await fire(() => $(bar.container, '[data-action="topic-clear"]')!.click());
    assert.equal(store.topic, null, 'Show all');
    await fire(() => setTopic('personal', 'img'));
    await fire(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    assert.equal(store.topic, null, 'Escape');
    assert.equal(chat.querySelectorAll('.chat-item').length, CHAT.length, 'all of it again');
    // one typed in a field is the field's
    await fire(() => setTopic('personal', 'img'));
    const field = document.body.appendChild(document.createElement('textarea'));
    field.focus();
    await fire(() => field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    field.remove();
    assert.deepEqual(store.topic, { desk: 'personal', slug: 'img' }, 'Escape in a field');
  });

  it('shows the whole chat to take the user to a post filtered out (a to-do item\'s, an activity row\'s)', async () => {
    await fire(() => setTopic('personal', 'w-docs'));
    await fire(() => showTodoSource('personal', { lines: [quoteLine('you', 'Plan.')], post: CHAT[1] }));
    assert.equal(store.topic, null);
  });

  it('files a message by its answer once one comes', async () => {
    await fire(() => setTopic('personal', 'w-docs'));
    await act(async () => log!.append([a('<!-- thread w-docs: and its test -->\nAdded.')]));
    assert.deepEqual(shown(), ['— 4 messages in other topics —', 'Fix the flaky test.', 'A race.', 'one more thing', 'Added.'], 'answered in the topic: in it');
  });

  it("filters the Desk's chat on show to a worker's topic from its name; filtered to it already, opens the agent itself", async () => {
    store.view.deskMode = true;
    store.view.activePaneId = 'hl:personal';
    const focused: string[] = [];
    vi.stubGlobal('fetch', (url: string) => { focused.push(url); return Promise.resolve({ ok: true, status: 200, json: async () => ({ ok: true }) }); });
    await fire(() => $(chat, '.chat-notice [data-agent="w-review"]')!.click());
    assert.deepEqual(store.topic, { desk: 'personal', slug: 'img' }, 'its notice: the topic a tag puts it under');
    await fire(() => $(chat, '.chat-thread [data-agent="w-review"]')!.click());
    assert.deepEqual(focused, ['/api/panes/p3/focus'], 'filtered to it already: the agent, in herdr (a PC)');
  });

  it('shows a message sent under the topic in it at once, before any answer, with its label', async () => {
    await fire(() => setTopic('personal', 'img'));
    await act(async () => log!.append([u('> Topic: img — PR #1 is open\n\nand the docs?')]));
    assert.deepEqual(shown().slice(-3), ['one more thing', '(pending)', 'and the docs?'], 'in the topic, not pending (the one before still is)');
    assert.equal($(chat, '.chat-user:last-child [data-sent-topic]')!.textContent, '# img');
  });

  it('lists the topics on a PC\'s Topics ▾, newest first, each with its summary; a pick filters', async () => {
    setTopicsFolded(true); // its pane folded: Topics ▾ in the topbar
    const r = await render(<TopicsMenu desk="personal" />);
    unmounts.push(r.unmount);
    await fire(() => $(r.container, '[data-action="topics"]')!.click());
    assert.deepEqual([...document.querySelectorAll<HTMLElement>('[data-pick]')].map((e) => e.dataset.pick), ['w-docs', 'img']);
    assert.ok($(document.body, '[data-pick="img"]')!.textContent!.includes('PR #1 is open'), 'its latest summary');
    await fire(() => $(document.body, '[data-pick="img"]')!.click());
    assert.deepEqual(store.topic, { desk: 'personal', slug: 'img' });
  });

  it('marks on Topics ▾ the topics updated since the user last looked, last updated first; closing the list is that look', async () => {
    setTopicsFolded(true);
    events = EVENTS;
    const r = await render(<TopicsMenu desk="personal" />);
    unmounts.push(r.unmount);
    await settle();
    assert.ok($(r.container, '.mantine-Indicator-indicator'), 'Topics ▾ says one moved');
    await fire(() => $(r.container, '[data-action="topics"]')!.click());
    const picks = (): HTMLElement[] => [...document.querySelectorAll<HTMLElement>('[data-pick]')];
    assert.deepEqual(picks().map((e) => e.dataset.pick), ['img', 'w-docs'], 'img moved last (its worker), though w-docs posted last');
    assert.deepEqual(picks().filter((e) => $(e, '[data-topic-new]')).map((e) => e.dataset.pick), ['img'], 'only what came after the look');
    assert.deepEqual(seenPosts, [], 'nothing marked while it is open');
    await fire(() => $(document.body, '[data-pick="w-docs"]')!.click());
    await settle();
    assert.deepEqual(seenPosts, [{ id: 3 }], 'closed: seen up to the newest');
    await fire(() => setAppState(withSeen(3))); // the State's mark moves
    assert.ok($(r.container, '.mantine-Indicator-indicator') === null, 'nothing new');
    await fire(() => $(r.container, '[data-action="topics"]')!.click());
    assert.ok($(document.body, '[data-topics] [data-topic-new]') === null);
    await fire(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    await settle();
    assert.deepEqual(seenPosts, [{ id: 3 }], 'nothing newer to mark');
  });

  it("marks them on a phone's sheet the same way", async () => {
    events = EVENTS;
    const r = await render(<TopicSheet desk="personal" />);
    unmounts.push(r.unmount);
    await settle();
    await fire(() => showTopicList(true));
    const rows = [...document.querySelectorAll<HTMLElement>('[data-topic-sheet] [data-action^="topic-"]')];
    assert.deepEqual(rows.map((e) => e.dataset.action), ['topic-img', 'topic-w-docs']);
    assert.deepEqual(rows.filter((e) => $(e, '[data-topic-new]')).map((e) => e.dataset.action), ['topic-img']);
    await fire(() => showTopicList(false));
    await settle();
    assert.deepEqual(seenPosts, [{ id: 3 }]);
  });

  it("has a phone's topbar Topics count those updated since the last look and open the sheet; none on a PC, whose pane has them", async () => {
    const setWide = fakeMedia(WIDE_QUERY, false);
    events = EVENTS;
    const r = await render(<><TopicsButton desk="personal" /><TopicSheet desk="personal" /></>);
    unmounts.push(r.unmount);
    await settle();
    const button = (): HTMLElement | null => $(r.container, '[data-action="topics-sheet"]');
    assert.equal($(r.container, '[data-topics-new]')!.textContent, '1', 'img moved since the look: on its corner');
    assert.equal(button()!.getAttribute('aria-label'), 'Topics, 1 updated since you last looked');
    await fire(() => button()!.click());
    assert.deepEqual([...document.querySelectorAll<HTMLElement>('[data-topic-sheet] [data-action^="topic-"]')].map((e) => e.dataset.action), ['topic-img', 'topic-w-docs'], 'its sheet');
    assert.equal(button()!.getAttribute('aria-expanded'), 'true');
    await fire(() => document.querySelector<HTMLElement>('[data-topic-sheet] [data-action="topic-img"]')!.click());
    await settle();
    assert.deepEqual(store.topic, { desk: 'personal', slug: 'img' }, 'a pick filters');
    assert.deepEqual(seenPosts, [{ id: 3 }], 'closed: looked at');
    await fire(() => setAppState(withSeen(3)));
    assert.ok($(r.container, '[data-topics-new]') === null && button()!.getAttribute('aria-label') === 'Topics', 'nothing new: no count');
    await setWide(true);
    assert.ok(button() === null, 'a PC: none');
  });

  it("marks nothing before the user's first look", async () => {
    setTopicsFolded(true);
    setAppState(withSeen(0));
    events = EVENTS;
    const r = await render(<TopicsMenu desk="personal" />);
    unmounts.push(r.unmount);
    await settle();
    assert.ok($(r.container, '.mantine-Indicator-indicator') === null);
  });
});

describe("a PC's right pane of topics", () => {
  const picks = (el: ParentNode): string[] => [...el.querySelectorAll<HTMLElement>('#topics-pane [data-pick]')].map((e) => e.dataset.pick!);
  const current = (el: ParentNode): string[] => [...el.querySelectorAll<HTMLElement>('#topics-pane [data-pick][aria-current="true"]')].map((e) => e.dataset.pick!);
  const dots = (el: ParentNode): string[] => [...el.querySelectorAll<HTMLElement>('#topics-pane [data-pick]')].filter((e) => $(e, '[data-topic-new]')).map((e) => e.dataset.pick!);
  async function pane(): Promise<HTMLElement> {
    const r = await render(<><TopicsMenu desk="personal" /><TopicsPane desk="personal" covered={false} /></>);
    unmounts.push(r.unmount);
    await settle();
    return r.container;
  }

  it('lists them last updated first, each with its summary and workers, under Everything; a pick filters the chat, again or Everything shows all', async () => {
    events = EVENTS;
    const p = await pane();
    assert.deepEqual(picks(p), ['', 'img', 'w-docs'], 'Everything, then img (its worker moved last), then w-docs');
    assert.deepEqual(current(p), [''], 'Everything, while the chat shows all');
    assert.ok($(p, '[data-pick=""]')!.textContent!.includes('7 items'));
    const img = $(p, '[data-pick="img"]')!;
    assert.ok(img.textContent!.includes('PR #1 is open') && img.textContent!.includes('w-review'), 'its latest summary, its worker by name');
    await fire(() => img.click());
    assert.deepEqual(store.topic, { desk: 'personal', slug: 'img' });
    assert.deepEqual(current(p), ['img']);
    assert.deepEqual(shown().slice(0, 2), ['Add image paste.', 'Plan.'], 'the chat filtered');
    await fire(() => img.click());
    assert.equal(store.topic, null, 'picked again: all of it');
    await fire(() => $(p, '[data-pick="w-docs"]')!.click());
    assert.deepEqual(current(p), ['w-docs']);
    await fire(() => $(p, '[data-pick=""]')!.click());
    assert.equal(store.topic, null, 'Everything');
    assert.deepEqual(current(p), ['']);
  });

  it('marks those updated since the last look; the topic on show is looked at on this device, the head\'s count all of them', async () => {
    events = EVENTS;
    const p = await pane();
    assert.deepEqual(dots(p), ['img']);
    assert.equal($(p, '[data-topics-new]')!.textContent, '1 updated');
    await fire(() => $(p, '[data-pick="img"]')!.click());
    await settle();
    assert.deepEqual(dots(p), [], 'img on show: looked at');
    assert.ok($(p, '[data-topics-new]') === null);
    assert.deepEqual(seenPosts, [], "the Desk's mark stays: a look at one topic, on this device");
    assert.deepEqual(JSON.parse(localStorage.getItem('herdr_topics_looked')!), { personal: { img: 3 } });
    // news of it while it is on show: looked at as it comes
    const news = async (id: number): Promise<void> => {
      events = [ev(id, 'report', { text: 'CI is green', agent: 'w-review', topic: 'img' }), ...events];
      await fire(() => { const s = withSeen(1); s.orchestrators.find((o) => o.name === 'personal')!.activity!.last = id; setAppState(s); });
      await settle();
    };
    await news(4);
    assert.deepEqual(dots(p), []);
    // the whole chat on show, news of it again: its dot, until the head's count marks them all
    await fire(() => $(p, '[data-pick=""]')!.click());
    await news(5);
    assert.deepEqual(dots(p), ['img']);
    await fire(() => $(p, '[data-action="topics-seen"]')!.click());
    assert.deepEqual(seenPosts, [{ id: 5 }]);
  });

  it("is a Desk's first look as it first shows one never looked at, its dots counting from then", async () => {
    setAppState(withSeen(0));
    events = EVENTS;
    await act(async () => { await readActivity('personal'); }); // its log as read (not an earlier test's)
    await pane();
    events = [...EVENTS];
    await fire(() => { const s = withSeen(0); s.orchestrators.find((o) => o.name === 'personal')!.activity!.last = 4; setAppState(s); });
    await settle(); // read again, the State's mark not moved yet
    assert.deepEqual(seenPosts, [{ id: 3 }], 'up to its newest event, once');
  });

  it("hides Topics ▾ while it shows; folded, a strip at the window's edge and Topics ▾ again, the choice kept, the focus on", async () => {
    events = EVENTS;
    const p = await pane();
    assert.ok($(p, '#topics-pane:not([data-folded])') && !$(p, '[data-action="topics"]'), 'the pane, no Topics ▾');
    assert.ok($(p, '#topics-pane [role="separator"][aria-controls="topics-pane"]'), 'its handle');
    await fire(() => $(p, '[data-action="topics-fold"]')!.click());
    assert.ok($(p, '#topics-pane[data-folded]') && $(p, '[data-action="topics"]'), 'a strip, Topics ▾ back');
    assert.equal(localStorage.getItem('herdr_topics_folded'), '1');
    const unfold = $(p, '[data-action="topics-unfold"]')!;
    assert.equal(unfold.getAttribute('aria-label'), 'Show the topics, 1 updated');
    assert.ok(document.activeElement === unfold, 'the focus on the strip');
    await fire(() => unfold.click());
    assert.ok($(p, '#topics-pane:not([data-folded])') && !$(p, '[data-action="topics"]'));
    assert.equal(localStorage.getItem('herdr_topics_folded'), null);
    assert.ok(document.activeElement === $(p, '[data-action="topics-fold"]'), 'the focus on ⇥');
  });

  it('shows Everything alone while the chat has no topic, stays while its Desk runs (its chat not on show yet), none for a stopped one', async () => {
    await act(async () => log!.reset([u('hello'), a('Hi.')]));
    const p = await pane();
    assert.deepEqual(picks(p), ['']);
    assert.ok($(p, '#topics-pane')!.textContent!.includes('No topics yet'));
    await act(async () => { log!.destroy(); log = null; await Promise.resolve(); });
    assert.deepEqual(picks(p), [''], 'a Desk switched to, or a reload: the column stays, its list to come');
    assert.ok(!$(p, '#topics-pane')!.textContent!.includes('No topics yet'));
    await fire(() => { const s = withSeen(1); s.orchestrators.find((o) => o.name === 'personal')!.paneId = null; setAppState(s); });
    assert.ok($(p, '#topics-pane') === null, 'stopped');
  });
});
