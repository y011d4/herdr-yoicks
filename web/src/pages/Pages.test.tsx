// @vitest-environment happy-dom
// A Desk's HTML pages (pages/Pages.tsx) where they show: under the topics in a PC's right pane, and behind the second tab
// of a phone's sheet of topics (topics/Topics.tsx).

import assert from 'node:assert/strict';
import { act } from 'react';
import { afterEach, beforeEach, describe, it, vi } from 'vitest';
import { state as recorded } from '../../test/contract.gen.ts';
import { fakeMedia, fire, render } from '../../test/render.ts';
import { emit, setAppState, setDeskChat, store } from '../shared/store.ts';
import { WIDE_QUERY } from '../theme.ts';
import { TopicSheet, TopicsPane, topicList } from '../topics/Topics.tsx';
import type { AppState, DeskPage } from '../types.ts';

const page = (id: string, title: string): DeskPage => ({ id, title, at: Date.now() - 60_000 });
let shelf: Record<string, DeskPage[]>; // what the bridge has, by Desk
let answered: Promise<void>; // its answers wait for it
/** the recorded State, personal's pages changed `n` times */
const changed = (n: number): AppState => {
  const s = structuredClone(recorded);
  s.orchestrators.find((o) => o.name === 'personal')!.pages = n;
  return s;
};
const settle = (): Promise<void> =>
  act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
const links = (): (string | null)[][] =>
  [...document.querySelectorAll('a[href^="/page/"]')].map((a) => [
    a.getAttribute('href'),
    a.getAttribute('target'),
    a.firstElementChild!.textContent,
  ]);
let unmount: () => Promise<void>;

beforeEach(() => {
  shelf = { personal: [page('b2', 'Three layouts'), page('a1', 'Test times')], work: [page('c3', "Work's own")] };
  answered = Promise.resolve();
  setAppState(changed(0));
  vi.stubGlobal('fetch', async (url: string) => {
    const desk = /\/api\/orchestrators\/([^/]+)\/pages$/.exec(url)?.[1];
    const body = desk ? { pages: shelf[desk] } : { events: [], topics: [], more: false, ok: true };
    if (desk) await answered;
    return { ok: true, status: 200, json: async () => body };
  });
});
afterEach(async () => {
  await unmount();
  setDeskChat({}, null);
  setAppState(null);
  vi.unstubAllGlobals();
});

const link = (up: boolean): Promise<void> =>
  fire(() => {
    store.wsConnected = up;
    emit();
  });

describe("a PC's right pane", () => {
  const pane = (): HTMLElement => document.querySelector<HTMLElement>('#topics-pane [data-pages-pane]')!;
  const draw = async (desk: string): Promise<void> => {
    fakeMedia(WIDE_QUERY, true);
    ({ unmount } = await render(<TopicsPane desk={desk} covered={false} />));
    await settle();
  };

  it("lists the Desk's own pages in the bridge's order, each opened in a tab of its own", async () => {
    await draw('personal');
    assert.deepEqual(links(), [
      ['/page/b2', '_blank', 'Three layouts'],
      ['/page/a1', '_blank', 'Test times'],
    ]);
    assert.match(pane().textContent!, /^Pages2/);
  });

  it('reads them again as the State says they changed, and as the link comes back', async () => {
    await draw('personal');
    shelf.personal = [page('d4', 'Just made'), ...shelf.personal];
    await fire(() => setAppState(changed(1)));
    await settle();
    assert.equal(links()[0][2], 'Just made');
    shelf.personal = [];
    await link(true);
    await settle();
    assert.ok(!links().length && pane().textContent!.includes('No pages yet'));
    await link(false);
  });

  it('says nothing of how many there are until they are read', async () => {
    let answer = (): void => {};
    answered = new Promise((r) => {
      answer = r;
    });
    await draw('personal');
    assert.equal(pane().textContent, 'Pages');
    answer();
    await settle();
    assert.equal(links().length, 2);
  });
});

describe("a phone's sheet of topics", () => {
  const tabs = (): HTMLElement[] => [...document.querySelectorAll<HTMLElement>('[data-topic-sheet] [role="tab"]')];
  const state = (): string[] => tabs().map((t) => `${t.textContent} ${t.getAttribute('aria-selected')}`);
  const topics = (): number => document.querySelectorAll('[data-topic-sheet] [data-action^="topic-"]').length;
  beforeEach(async () => {
    fakeMedia(WIDE_QUERY, false);
    const text = '<!-- topic img: PR #1 is open -->\nIt waits for CI.';
    setDeskChat({}, { desk: 'personal', items: [{ kind: 'assistant', text, sidechain: false, ts: null }] });
    ({ unmount } = await render(<TopicSheet desk="personal" />));
    await fire(() => topicList.open('personal'));
    await settle();
  });

  it('has the pages behind its other tab, from their top, and opens on the topics again', async () => {
    assert.deepEqual([state(), topics(), links().length], [['Topics 1 true', 'Pages 2 false'], 1, 0]);
    const sheet = document.querySelector<HTMLElement>('[data-topic-sheet]')!;
    sheet.scrollTop = 40;
    await fire(() => tabs()[1].click());
    assert.deepEqual([state(), topics(), sheet.scrollTop], [['Topics 1 false', 'Pages 2 true'], 0, 0]);
    assert.deepEqual(links()[0], ['/page/b2', '_blank', 'Three layouts']);
    await fire(() => topicList.close());
    await fire(() => topicList.open('personal'));
    assert.deepEqual([tabs()[0].getAttribute('aria-selected'), topics()], ['true', 1]);
    await fire(() => topicList.close());
  });
});
