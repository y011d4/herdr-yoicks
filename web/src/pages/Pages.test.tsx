// @vitest-environment happy-dom
// A Desk's HTML pages (pages/Pages.tsx) where they show: under the topics in a PC's right pane, and behind the second tab
// of a phone's sheet of topics (topics/Topics.tsx); and the list that has their older versions and deletes them (PageList.tsx),
// from the pane's Manage, in the sheet and on a stopped Desk's screen.

import assert from 'node:assert/strict';
import { act } from 'react';
import { afterEach, beforeEach, describe, it, vi } from 'vitest';
import { state as recorded } from '../../test/contract.gen.ts';
import { fakeMedia, fire, render } from '../../test/render.ts';
import { prefetchScreens } from '../app/lazy.tsx';
import { StoppedDesk } from '../chat/StoppedDesk.tsx';
import * as notify from '../shared/notify.ts';
import { emit, setAppState, setDeskChat, store } from '../shared/store.ts';
import { WIDE_QUERY } from '../theme.ts';
import { setTopicsFolded, TopicSheet, TopicsButton, TopicsPane, topicList } from '../topics/Topics.tsx';
import type { AppState, DeskPage } from '../types.ts';

const DAY = 86_400_000;
const MADE = Date.now() - 60_000; // one time for all: read for each, a later one could be newer than the first in the list
/** updated `versions` - 1 times, each a day after the one before */
const page = (id: string, title: string, versions = 1): DeskPage => {
  const at = MADE;
  return {
    id,
    title,
    at,
    until: at + 30 * DAY,
    versions: Array.from({ length: versions }, (_, i) => ({ n: versions - i, at: at - i * DAY })),
  };
};
let shelf: Record<string, DeskPage[]>; // what the bridge has, by Desk
let answered: Promise<void>; // its answers wait for it
let refused: string[]; // the pages it can't delete
let deleted: string[]; // what it was asked to
/** the recorded State, each Desk's pages changed `n` times */
const changed = (n: number): AppState => {
  const s = structuredClone(recorded);
  for (const o of s.orchestrators) o.pages = n;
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
    a.closest('[data-page-list]') ? a.firstChild!.textContent : a.firstElementChild!.textContent,
  ]);
let unmount: () => Promise<void>;

beforeEach(async () => {
  await prefetchScreens(); // PageList.tsx, its own chunk
  shelf = { personal: [page('b2', 'Three layouts'), page('a1', 'Test times')], work: [page('c3', "Work's own")] };
  answered = Promise.resolve();
  [refused, deleted] = [[], []];
  setAppState(changed(0));
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    const gone = init?.method === 'DELETE' && /\/api\/orchestrators\/([^/]+)\/pages\/([^/]+)$/.exec(url);
    if (gone) {
      deleted.push(`${gone[1]} ${gone[2]}`);
      if (refused.includes(gone[2]))
        return { ok: false, status: 500, json: async () => ({ error: { code: 'failed', message: 'a full disk' } }) };
      shelf[gone[1]] = shelf[gone[1]].filter((p) => p.id !== gone[2]);
      await fire(() => setAppState(changed(deleted.length)));
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    }
    const desk = /\/api\/orchestrators\/([^/]+)\/pages$/.exec(url)?.[1];
    const body = desk ? { pages: shelf[desk] } : { events: [], topics: [], more: false, ok: true };
    if (desk) await answered;
    return { ok: true, status: 200, json: async () => body };
  });
});
afterEach(async () => {
  await unmount();
  setTopicsFolded(false);
  localStorage.clear();
  setDeskChat({}, null);
  setAppState(null);
  vi.unstubAllGlobals();
});

const link = (up: boolean): Promise<void> =>
  fire(() => {
    store.wsConnected = up;
    emit();
  });

/** the Desks' pages as they are on the shelf now, the State's `n`-th change */
const told = async (n: number): Promise<void> => {
  await fire(() => setAppState(changed(n)));
  await settle();
};
const text = '<!-- topic img: PR #1 is open -->\nIt waits for CI.';
const chat = (desk: string): void =>
  setDeskChat({}, { desk, items: [{ kind: 'assistant', text, sidechain: false, ts: null }] });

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

  it("has on its edge the handle for the topics' height", async () => {
    await draw('personal');
    const over = document.getElementById(pane().querySelector('[role="separator"]')!.getAttribute('aria-controls')!)!;
    assert.ok(over.matches('#topics-pane > :has(+ [data-pages-pane])'));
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

describe("a PC's right pane hidden to its strip", () => {
  const draw = async (desk = 'personal'): Promise<void> => {
    fakeMedia(WIDE_QUERY, true);
    ({ unmount } = await render(<TopicsPane desk={desk} covered={false} />));
    await settle();
  };
  const button = (name: string): HTMLElement =>
    document.querySelector<HTMLElement>(`#topics-pane [data-action="${name}"]`)!;
  const strip = (): (string | null)[][] =>
    [...document.querySelectorAll('#topics-pane[data-folded] button')].map((b) => [
      b.getAttribute('aria-label'),
      b.textContent,
    ]);
  const press = (name: string): Promise<void> => fire(() => button(name).click());
  /** a page of the Desk's made now, `ago` ms before */
  const made = (id: string, desk = 'personal', ago = 0): void => {
    shelf[desk] = [{ ...page(id, 'Just made'), at: Date.now() - ago }, ...shelf[desk]];
  };
  beforeEach(() => setTopicsFolded(true));

  it('names the topics and the pages, each opening the pane: the pages are reached with it hidden', async () => {
    await draw();
    assert.deepEqual(strip(), [
      ['Show the topics', 'Topics'],
      ['Show the pages', 'Pages'],
    ]);
    assert.ok(!links().length);
    await press('pages-unfold');
    assert.deepEqual(
      links().map(([href]) => href),
      ['/page/b2', '/page/a1'],
    );
    assert.equal(document.activeElement?.getAttribute('href'), '/page/b2'); // the newest: Enter opens it
    await press('topics-fold');
    assert.equal(document.activeElement, button('topics-unfold'));
    await press('topics-unfold');
    assert.equal(document.activeElement, button('topics-fold'));
  });

  it('counts the pages that came or changed since their list was last on show, kept in this browser', async () => {
    await draw();
    made('d4');
    shelf.personal[2].at = Date.now(); // a new version of an older one
    await told(1);
    assert.deepEqual(strip()[1], ['Show the pages, 2 new', 'Pages2']);
    await unmount(); // a reload
    await draw();
    assert.deepEqual(strip()[1], ['Show the pages, 2 new', 'Pages2']);
    await press('pages-unfold');
    made('e5');
    await told(2); // in sight as it comes
    await press('topics-fold');
    assert.deepEqual(strip()[1], ['Show the pages', 'Pages']);
  });

  it('goes on to the newest once they are read, where Pages is pressed before: no Enter there hides them again', async () => {
    let answer = (): void => {};
    answered = new Promise((r) => {
      answer = r;
    });
    await draw();
    await press('pages-unfold');
    assert.ok(document.activeElement!.matches('[data-pages-pane]'));
    answer();
    await settle();
    assert.equal(document.activeElement!.getAttribute('href'), '/page/b2');
  });

  it('reads them again as it opens, where the read behind the strip failed', async () => {
    answered = Promise.reject(new Error('offline'));
    answered.catch(() => {});
    await draw();
    answered = Promise.resolve();
    await press('pages-unfold');
    await settle();
    assert.equal(links().length, 2);
  });

  it("takes a stopped Desk's screen for a look at them too", async () => {
    await draw();
    made('d4');
    await told(1);
    assert.deepEqual(strip()[1], ['Show the pages, 1 new', 'Pages1']);
    await unmount();
    ({ unmount } = await render(<StoppedDesk name="personal" />));
    await settle();
    await unmount();
    await draw(); // started again
    assert.deepEqual(strip()[1], ['Show the pages', 'Pages']);
  });

  it('counts none of those left as the newest goes, nor of another Desk', async () => {
    await draw();
    shelf.personal.shift();
    made('f6', 'work');
    await told(1);
    assert.deepEqual(strip()[1], ['Show the pages', 'Pages']);
    await unmount();
    const s = changed(1);
    for (const o of s.orchestrators) o.paneId = `hl:${o.name}`; // work runs too
    setAppState(s);
    await draw('work'); // its first time in this browser: all of it is old
    assert.deepEqual(strip()[1], ['Show the pages', 'Pages']);
  });

  it("counts a Desk's first page, and leaves the focus on ⇥ with none to go to", async () => {
    shelf.personal = [];
    await draw();
    await press('pages-unfold');
    assert.equal(document.activeElement, button('topics-fold'));
    await press('topics-fold');
    made('d4');
    await told(1);
    assert.deepEqual(strip()[1], ['Show the pages, 1 new', 'Pages1']);
  });

  it('says none is new where the browser keeps nothing', async () => {
    // a stub, as a spy on happy-dom's setItem isn't called; afterEach takes it off
    vi.stubGlobal('localStorage', {
      getItem: () => null,
      removeItem: () => {},
      clear: () => {},
      setItem: () => {
        throw new Error('full');
      },
    });
    await draw();
    made('d4');
    await told(1);
    assert.deepEqual(strip()[1], ['Show the pages', 'Pages']);
  });
});

describe("a phone's sheet of topics", () => {
  const tabs = (): HTMLElement[] => [...document.querySelectorAll<HTMLElement>('[data-topic-sheet] [role="tab"]')];
  const state = (): string[] => tabs().map((t) => `${t.textContent} ${t.getAttribute('aria-selected')}`);
  const topics = (): number => document.querySelectorAll('[data-topic-sheet] [data-action^="topic-"]').length;
  beforeEach(async () => {
    fakeMedia(WIDE_QUERY, false);
    chat('personal');
    ({ unmount } = await render(
      <>
        <TopicsButton desk="personal" />
        <TopicSheet desk="personal" />
      </>,
    ));
    await settle();
    await fire(() => topicList.open('personal'));
    await settle();
  });

  it('has the pages behind its other tab, from their top, and opens on the topics again', async () => {
    assert.deepEqual([state(), topics(), links().length], [['Topics 1 true', 'Pages 2 false'], 1, 0]);
    const sheet = document.querySelector<HTMLElement>('[data-topic-sheet]')!;
    sheet.scrollTop = 40;
    await fire(() => tabs()[1].click());
    await settle();
    assert.deepEqual([state(), topics(), sheet.scrollTop], [['Topics 1 false', 'Pages 2 true'], 0, 0]);
    assert.deepEqual(links()[0], ['/page/b2', '_blank', 'Three layouts']);
    await fire(() => topicList.close());
    await fire(() => topicList.open('personal'));
    assert.deepEqual([tabs()[0].getAttribute('aria-selected'), topics()], ['true', 1]);
    await fire(() => topicList.close());
  });

  it('says how many pages are new, on its button and its tab, until that tab is looked at', async () => {
    const button = (): (string | null)[] => {
      const b = document.querySelector('[data-action="topics-sheet"]')!;
      return [b.getAttribute('aria-label'), b.parentElement!.querySelector('[data-topics-new]')?.textContent ?? null];
    };
    assert.deepEqual(button(), ['Topics and pages', null]);
    shelf.personal = [{ ...page('d4', 'Just made'), at: Date.now() }, ...shelf.personal];
    await told(1);
    assert.deepEqual(button(), ['Topics and pages, 1 updated since you last looked', '1']);
    assert.deepEqual(state(), ['Topics 1 true', 'Pages 3 1 new false']);
    await fire(() => tabs()[1].click());
    assert.deepEqual(
      [state(), button()],
      [
        ['Topics 1 false', 'Pages 3 true'],
        ['Topics and pages', null],
      ],
    );
    await fire(() => topicList.close());
  });
});

describe('the list with older versions and deleting', () => {
  const $ = <T extends HTMLElement>(sel: string): T | null => document.querySelector<T>(sel);
  const list = (): HTMLElement | null => $('[data-page-list]');
  const rows = (): string[] => [...list()!.querySelectorAll('[data-page]')].map((r) => r.getAttribute('data-page')!);
  const tick = (id: string): Promise<void> => fire(() => $(`[data-page="${id}"] input`)!.click());
  const press = (action: string): Promise<void> => fire(() => $(`[data-action="${action}"]`)!.click());
  /** Delete, with what it asks read: pressed half a second after it asked */
  const sure = async (): Promise<void> => {
    const now = performance.now() + 500;
    const clock = vi.spyOn(performance, 'now').mockReturnValue(now);
    await press('pages-delete');
    clock.mockRestore();
  };
  /** what Delete says, and whether it can be pressed */
  const del = (): [string, boolean] => {
    const b = $<HTMLButtonElement>('[data-action="pages-delete"]')!;
    return [b.textContent!, !b.disabled];
  };
  const manage = async (): Promise<void> => {
    fakeMedia(WIDE_QUERY, true);
    ({ unmount } = await render(<TopicsPane desk="personal" covered={false} />));
    await settle();
    await press('pages-manage');
    await settle();
  };
  beforeEach(() => {
    shelf.personal = [page('b2', 'Three layouts', 3), page('a1', 'Test times'), page('e5', 'Release checklist')];
  });

  it("opens from the pane's Manage, a click and nothing less, and closes by it, its ✕ and Escape", async () => {
    fakeMedia(WIDE_QUERY, true);
    ({ unmount } = await render(<TopicsPane desk="personal" covered={false} />));
    await settle();
    const button = $('[data-action="pages-manage"]')!;
    await fire(() => {
      for (const type of ['pointerover', 'mouseover', 'mouseenter', 'focusin'])
        button.dispatchEvent(new MouseEvent(type, { bubbles: true }));
    });
    assert.ok(!list());
    for (const close of [
      () => button.click(),
      () => $('[role="dialog"] [aria-label="Close"]')!.click(),
      () => list()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })),
    ]) {
      await fire(() => button.click());
      assert.deepEqual([rows(), button.getAttribute('aria-expanded')], [['b2', 'a1', 'e5'], 'true']);
      await fire(close);
      assert.deepEqual([!!list(), button.getAttribute('aria-expanded')], [false, 'false']);
    }
    shelf.personal = [];
    await fire(() => setAppState(changed(1)));
    await settle();
    assert.ok(!$('[data-action="pages-manage"]')); // nothing to manage
  });

  it('opens each page and its older versions in a tab of its own, and says how many there are and until when', async () => {
    await manage();
    assert.deepEqual(
      [...list()!.querySelectorAll('a')].map((a) => [
        a.getAttribute('href'),
        a.target,
        a.rel,
        a.firstChild!.textContent,
      ]),
      [
        ['/page/b2', '_blank', 'noopener', 'Three layouts'],
        ['/page/b2/2', '_blank', 'noopener', 'v'],
        ['/page/b2/1', '_blank', 'noopener', 'v'],
        ['/page/a1', '_blank', 'noopener', 'Test times'],
        ['/page/e5', '_blank', 'noopener', 'Release checklist'],
      ],
    );
    assert.match(
      $('[data-page="b2"]')!.textContent!,
      /^Three layouts3 versions, updated \w+ \d\d:\d\d · until \d+\/\d+older:v2v1$/,
    );
    assert.match($('[data-page="a1"]')!.textContent!, /^Test timesadded \w+ \d\d:\d\d · until \d+\/\d+$/);
  });

  it('deletes those ticked, once asked with their titles and versions, and sure', async () => {
    await manage();
    assert.deepEqual(del(), ['Delete…', false]); // none ticked: there all the same, or the first tick would move the rows
    await tick('b2');
    assert.deepEqual(del(), ['Delete 1 page…', true]);
    await tick('e5');
    const clock = vi.spyOn(performance, 'now').mockReturnValue(performance.now()); // however slow the test
    await press('pages-delete');
    await press('pages-delete'); // a double tap's second
    clock.mockRestore();
    assert.deepEqual([rows(), deleted], [['b2', 'e5'], []]); // asked first, of those alone
    assert.match(list()!.textContent!, /Three layouts3 versions.*Every version goes for good/);
    assert.ok(document.activeElement === list()); // the button that had the focus went
    await press('pages-back');
    assert.deepEqual([rows(), $<HTMLInputElement>('[data-page="e5"] input')!.checked], [['b2', 'a1', 'e5'], true]);
    await press('pages-delete');
    assert.deepEqual(del(), ['Delete 2 pages', true]);
    await sure();
    await settle();
    assert.deepEqual([deleted, rows()], [['personal b2', 'personal e5'], ['a1']]);
    assert.deepEqual(del(), ['Delete…', false]);
  });

  it('says which could not be deleted, and keeps it', async () => {
    const said = vi.spyOn(notify, 'showToast').mockImplementation(() => {});
    refused = ['a1'];
    await manage();
    await tick('a1');
    await tick('e5');
    await press('pages-delete');
    await sure();
    await settle();
    assert.deepEqual([rows(), said.mock.calls], [['b2', 'a1'], [['Could not delete 1 of 2 pages', 'a full disk']]]);
    assert.equal($<HTMLInputElement>('[data-page="a1"] input')!.checked, false);
    said.mockRestore();
  });

  it('asks no more of one that went meanwhile', async () => {
    await manage();
    await tick('a1');
    await press('pages-delete');
    shelf.personal = shelf.personal.slice(0, 1);
    await fire(() => setAppState(changed(5))); // not 1: the deletion below says that
    await settle();
    assert.deepEqual([rows(), del()], [['b2'], ['Delete…', false]]);
    await tick('b2');
    assert.deepEqual(del(), ['Delete 1 page…', true]); // not asked yet
    await press('pages-delete');
    await sure();
    await settle();
    assert.ok(!list()); // the last one gone
    shelf.personal = [page('f6', 'Just made')];
    await fire(() => setAppState(changed(9)));
    await settle();
    assert.deepEqual([links().length, !!list()], [1, false]); // and not back by itself
  });

  it("is a phone's Pages tab, without a ✕ of its own, and keeps to the Desk on show", async () => {
    fakeMedia(WIDE_QUERY, false);
    setDeskChat({}, { desk: 'work', items: [{ kind: 'assistant', text: 'Hello.', sidechain: false, ts: null }] });
    ({ unmount } = await render(<TopicSheet desk="work" />));
    await fire(() => topicList.open('work'));
    await settle();
    await fire(() => $('[data-topic-sheet] [role="tab"]:last-child')!.click());
    assert.deepEqual([rows(), !!$('[data-page-list] [aria-label="Close"]')], [['c3'], false]);
    await tick('c3');
    await press('pages-delete');
    await sure();
    await settle();
    assert.deepEqual([deleted, rows()], [['work c3'], []]);
    assert.match(list()!.textContent!, /^No pages yet/);
    await fire(() => topicList.close());
  });

  it("is on a stopped Desk's screen, which has no list of topics, until its last page is gone", async () => {
    ({ unmount } = await render(<StoppedDesk name="work" />));
    await settle();
    assert.deepEqual([rows(), !!$('[data-page-list] [aria-label="Close"]')], [['c3'], false]);
    await tick('c3');
    await press('pages-delete');
    await sure();
    await settle();
    assert.deepEqual([deleted, !!list(), !!$('#btn-desk-start')], [['work c3'], false, true]);
  });
});
