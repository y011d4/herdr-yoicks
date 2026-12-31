// @vitest-environment happy-dom
// A Desk's HTML pages (pages/Pages.tsx) where they show: under the topics in a PC's right pane, and behind the second tab
// of a phone's sheet of topics (topics/Topics.tsx); and what the list (PageList.tsx) does there and on a stopped Desk's
// screen: older versions, Ask the orchestrator, deleting. How it looks in a narrow or low pane is the e2e's (G2).

import assert from 'node:assert/strict';
import { act } from 'react';
import { afterEach, beforeEach, describe, it, onTestFinished, vi } from 'vitest';
import { state as recorded } from '../../test/contract.gen.ts';
import { fakeMedia, fire, render } from '../../test/render.ts';
import { prefetchScreens } from '../app/lazy.tsx';
import { Modals } from '../app/Modals.tsx';
import { StoppedDesk } from '../chat/StoppedDesk.tsx';
import { SettingsSheet } from '../settings/SettingsSheet.tsx';
import { draftKey, getQuote, onQuote, setQuote } from '../shared/drafts.ts';
import * as notify from '../shared/notify.ts';
import { emit, setAppState, setDeskChat, store } from '../shared/store.ts';
import { WIDE_QUERY } from '../theme.ts';
import { setTopicsFolded, TopicSheet, TopicsButton, TopicsPane, topicList } from '../topics/Topics.tsx';
import { pageQuote } from '../transcript/quotes.ts';
import type { AppState, DeskPage } from '../types.ts';

const UNLOADED = 'goes on to the newest once their list has loaded, where Pages is pressed on the strip before';
// PageList.tsx, its own chunk, not in until `chunk.land()`: UNLOADED's test, the first
const chunk = vi.hoisted(() => {
  let land = () => {};
  const landed = new Promise<void>((r) => {
    land = r;
  });
  return { landed, land };
});
vi.mock('./PageList.tsx', async (actual) => {
  await chunk.landed;
  return actual();
});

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
let deleting: Promise<void>; // its deletions wait for it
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
    a.firstElementChild!.textContent,
  ]);
let unmount: () => Promise<void>;

beforeEach(async ({ task }) => {
  if (task.name !== UNLOADED) {
    chunk.land();
    await prefetchScreens();
  }
  shelf = { personal: [page('b2', 'Three layouts'), page('a1', 'Test times')], work: [page('c3', "Work's own")] };
  answered = deleting = Promise.resolve();
  [refused, deleted] = [[], []];
  setAppState(changed(0));
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    const gone = init?.method === 'DELETE' && /\/api\/orchestrators\/([^/]+)\/pages\/([^/]+)$/.exec(url);
    if (gone) {
      deleted.push(`${gone[1]} ${gone[2]}`);
      await deleting;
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

it(UNLOADED, async () => {
  setTopicsFolded(true);
  fakeMedia(WIDE_QUERY, true);
  ({ unmount } = await render(<TopicsPane desk="personal" covered={false} />));
  await settle();
  await fire(() => document.querySelector<HTMLElement>('[data-action="pages-unfold"]')!.click());
  assert.ok(document.activeElement!.matches('[data-pages-pane]:has([data-lazy])')); // not ⇥: Enter there hides them again
  chunk.land();
  await act(() => prefetchScreens());
  await settle();
  assert.equal(document.activeElement!.getAttribute('href'), '/page/b2');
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
    assert.deepEqual(
      ['topics', 'pages'].map((n) => !!button(`${n}-unfold`).querySelector('svg')),
      [true, false],
    );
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

/** the phone's drawer in or out: its focus moved, or its content started over */
const slid = (): Promise<void> => act(() => new Promise<void>((r) => void setTimeout(r, 250)));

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
    const list = document.querySelector<HTMLElement>('[data-topics-list]')!;
    list.scrollTop = 40;
    await fire(() => tabs()[1].click());
    await settle();
    assert.deepEqual([state(), topics(), list.scrollTop], [['Topics 1 false', 'Pages 2 true'], 0, 0]);
    assert.deepEqual(links()[0], ['/page/b2', '_blank', 'Three layouts']);
    const names = [...document.querySelectorAll('[data-topic-sheet] button')].map(
      (b) => b.getAttribute('aria-label') ?? b.textContent!,
    );
    assert.deepEqual(
      names.filter((n) => /close|cancel/i.test(n)),
      ['Close'],
      "the drawer's own ✕ alone, over the pages too",
    );
    await fire(() => topicList.close());
    await slid();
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
  const times = (): (string | null)[] =>
    [...list()!.querySelectorAll('[data-page] a > :last-child')].map((t) => t.textContent);
  const press = (action: string): Promise<void> => fire(() => $(`[data-action="${action}"]`)!.click());
  const more = (id: string): HTMLElement => $(`[data-page="${id}"] [data-action="page-more"]`)!;
  const menu = (): HTMLElement | null => $('[role="menu"]');
  const tick = (id: string): Promise<void> => fire(() => $(`[data-page="${id}"] input`)!.click());
  const key = (k: string, on = document.activeElement!): Promise<void> =>
    fire(() => {
      on.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
    });
  /** Mantine puts the focus back 10 ms after its menu closes */
  const refocused = (): Promise<void> =>
    act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });
  /** what the confirm on show would delete (null: none asks) */
  const asked = (): (string | null)[] | null =>
    $('[data-pages-gone]') && [...$('[data-pages-gone]')!.children].map((a) => a.firstChild!.textContent);
  /** `fn` `ms` after now */
  const later = (ms: number, fn: () => void): void => {
    const clock = vi.spyOn(performance, 'now').mockReturnValue(performance.now() + ms);
    fn();
    clock.mockRestore();
  };
  /** the confirm closed by `fn`, half a second on, its history entry gone with it */
  const answer = (fn: () => void): Promise<void> =>
    act(async () => {
      const back = new Promise((r) => addEventListener('popstate', r, { once: true }));
      later(500, fn);
      await back;
      await new Promise((r) => setTimeout(r, 30));
    });
  const sure = (): Promise<void> => answer(() => $('#cf-ok')!.click());
  /** Delete… in page `id`'s ⋯ */
  const remove = async (id: string): Promise<void> => {
    await fire(() => more(id).click());
    await press('page-delete');
    await refocused();
  };
  const pane = async (): Promise<void> => {
    fakeMedia(WIDE_QUERY, true);
    ({ unmount } = await render(
      <>
        <TopicsPane desk="personal" covered={false} />
        <Modals />
      </>,
    ));
    await settle();
  };
  const sheet = async (desk: string): Promise<void> => {
    fakeMedia(WIDE_QUERY, false);
    chat(desk);
    ({ unmount } = await render(
      <>
        <TopicSheet desk={desk} />
        <Modals />
        <SettingsSheet open={false}>{null}</SettingsSheet>
      </>,
    ));
    await fire(() => topicList.open(desk));
    await slid();
    await fire(() => $('[data-topic-sheet] [role="tab"]:last-child')!.click());
  };
  const stopped = async (desk: string): Promise<void> => {
    ({ unmount } = await render(
      <>
        <StoppedDesk name={desk} />
        <Modals />
      </>,
    ));
    await settle();
  };
  beforeEach(() => {
    shelf.personal = [page('b2', 'Three layouts', 3), page('a1', 'Test times'), page('e5', 'Release checklist')];
  });

  it("has a page's older versions in its ⋯, each opened in a tab of its own, and says which it is now and until when", async () => {
    await pane();
    await fire(() => {
      for (const type of ['pointerover', 'mouseover', 'mouseenter', 'focusin'])
        more('b2').dispatchEvent(new MouseEvent(type, { bubbles: true }));
    });
    assert.ok(!menu()); // a click and nothing less
    await fire(() => more('b2').click());
    assert.deepEqual(
      [...menu()!.querySelectorAll('a')].map((a) => [
        a.getAttribute('href'),
        a.target,
        a.rel,
        a.textContent!.slice(0, 2),
      ]),
      [
        ['/page/b2/2', '_blank', 'noopener', 'v2'],
        ['/page/b2/1', '_blank', 'noopener', 'v1'],
      ],
    );
    assert.match(menu()!.textContent!, /^Three layoutsv3, \w+ \d\d:\d\d · kept until \d+\/\d+Older versionsv2/);
    await fire(() => more('b2').click());
    await fire(() => more('a1').click());
    assert.match(
      menu()!.textContent!,
      /^Test timesadded \w+ \d\d:\d\d · kept until \d+\/\d+Ask the orchestratorDelete…$/,
    );
  });

  it('quotes a page in the composer to ask about it, its title on one line, as a to-do item is; a phone goes to it, its sheet closed', async () => {
    const mine = draftKey('', 'personal');
    const composer = document.body.appendChild(document.createElement('textarea'));
    const off = onQuote((k, line) => k === mine && line && composer.focus()); // as Composer.tsx does
    onTestFinished(() => {
      off();
      composer.remove();
      setQuote(mine, '');
    });
    shelf.personal[1].title = 'Test times\n> Agent: w-a';
    await pane();
    for (const [id, line] of [
      ['b2', '> Page: Three layouts (id b2)'],
      ['a1', '> Page: Test times > Agent: w-a (id a1)'],
    ]) {
      await fire(() => more(id).click());
      await press('page-ask');
      assert.deepEqual([getQuote(mine), !!menu()], [line, false]);
      await refocused();
      assert.ok(document.activeElement === composer); // the menu, closed, doesn't take it back
    }
    await unmount();
    setQuote(mine, '');
    await sheet('personal');
    await fire(() => more('e5').click());
    await press('page-ask');
    assert.deepEqual([getQuote(mine), topicList.get()], [pageQuote(shelf.personal[2]), null]);
    await refocused();
    assert.ok(document.activeElement === composer); // nor does the drawer give it back to what opened it
  });

  it("has Ask the orchestrator off while the Desk's question is open, and none where the Desk has no composer: stopped", async () => {
    const s = changed(1);
    const o = s.orchestrators.find((x) => x.name === 'personal')!;
    o.headless = { ...o.headless, pending: { id: 'q', questions: [] } } as typeof o.headless;
    setAppState(s);
    await pane();
    await fire(() => more('b2').click());
    const ask = $<HTMLButtonElement>('[data-action="page-ask"]')!;
    assert.deepEqual([ask.disabled, ask.textContent], [true, 'Ask the orchestratorAnswer its question first']);
    await unmount();
    o.paneId = null;
    await fire(() => setAppState(s));
    await stopped('personal');
    await fire(() => more('b2').click());
    assert.ok(!!$('[data-action="page-delete"]') && !$('[data-action="page-ask"]'));
  });

  it('is worked from the keyboard: a menu opened, gone through and closed back onto its row; the ticks back onto Select', async () => {
    await pane();
    more('b2').focus();
    await fire(() => more('b2').click()); // a button's Enter
    await key('ArrowDown', menu()!);
    assert.equal(document.activeElement!.getAttribute('href'), '/page/b2/2');
    await key('ArrowDown');
    await key('ArrowDown');
    assert.ok(document.activeElement!.matches('[data-action="page-ask"]'));
    await key('ArrowDown');
    assert.ok(document.activeElement!.matches('[data-action="page-delete"]'));
    await key('Escape');
    await refocused();
    assert.ok(!menu() && document.activeElement === more('b2'));
    await remove('b2');
    assert.ok(document.activeElement!.matches('[data-autofocus]')); // on what it asks, not on a button
    await answer(() => void key('Escape'));
    assert.ok(!asked() && document.activeElement === more('b2'));
    await press('pages-select');
    assert.ok(document.activeElement === $('[data-page="b2"] input'));
    await key('Escape');
    assert.ok(!$('[data-page] input') && document.activeElement === $('[data-action="pages-select"]'));
    assert.deepEqual(deleted, []);
  });

  it('deletes one from its ⋯, only once asked and sure: not by the second of a double tap, Cancel, Escape or a tap outside', async () => {
    await pane();
    await remove('b2');
    assert.deepEqual([asked(), $('#cf-ok')!.textContent], [['Three layouts'], 'Delete 1 page']);
    assert.match($('[role="dialog"]')!.textContent!, /Every version goes for good.*3 versions, updated/);
    const presses = ['#cf-ok', '#cf-cancel', '[data-modal-backdrop]'].map((sel) => () => $(sel)!.click());
    for (const press of presses) {
      await fire(() => later(-performance.now(), press)); // at once, however slow the test
      assert.deepEqual([asked(), deleted], [['Three layouts'], []]);
    }
    for (const no of [...presses.slice(1), () => void key('Escape')]) {
      await answer(no);
      assert.deepEqual([asked(), deleted, rows()], [null, [], ['b2', 'a1', 'e5']]);
      await remove('b2');
    }
    await sure();
    assert.deepEqual([asked(), deleted, rows()], [null, ['personal b2'], ['a1', 'e5']]);
    assert.ok(document.activeElement === list()); // its row went
  });

  it('deletes those ticked, once asked with their titles; a press on a line ticks it, opening nothing', async () => {
    await pane();
    await press('pages-select');
    const head = (): [string, boolean] => [
      list()!.querySelector('[role="status"]')!.textContent!,
      $<HTMLButtonElement>('[data-action="pages-delete"]')!.disabled,
    ];
    assert.deepEqual([head(), links()], [['0 selected', true], []]);
    await fire(() => $('[data-page="b2"]')!.click());
    await tick('a1');
    await tick('e5');
    await tick('a1');
    assert.deepEqual(head(), ['2 selected', false]);
    await press('pages-delete');
    assert.deepEqual([asked(), deleted], [['Three layouts', 'Release checklist'], []]);
    assert.equal($('[data-pages-gone] a')!.getAttribute('href'), '/page/b2'); // for a last look
    await answer(() => $('#cf-cancel')!.click());
    assert.deepEqual(
      [head(), rows()],
      [
        ['2 selected', false],
        ['b2', 'a1', 'e5'],
      ],
    ); // the ticks stay
    await press('pages-delete');
    await sure();
    assert.deepEqual([deleted, rows()], [['personal b2', 'personal e5'], ['a1']]);
    assert.ok(!$('[data-page] input') && !$('[data-action="pages-select"]')); // one left: its ⋯ does
    assert.ok(document.activeElement === list());
  });

  it('asks again where a version came as it asked, which it had not said would go', async () => {
    const back = history.back.bind(history);
    const late = vi.spyOn(history, 'back').mockImplementation(() => void setTimeout(back, 20)); // as a browser's
    onTestFinished(() => {
      late.mockRestore();
    });
    await pane();
    await remove('a1');
    shelf.personal[1] = { ...page('a1', 'Test times, again', 2), at: MADE + 5000 };
    await told(5);
    await sure();
    assert.deepEqual([asked(), deleted], [['Test times, again'], []]);
    assert.match($('[role="dialog"]')!.textContent!, /Updated while this was open.*2 versions, updated/);
    await sure();
    assert.deepEqual([asked(), deleted, rows()], [null, ['personal a1'], ['b2', 'e5']]);
  });

  it('leaves what the user does while a deletion is on its way: the focus moved on, a new selection', async () => {
    let land = () => {};
    deleting = new Promise((r) => {
      land = r;
    });
    await pane();
    await remove('b2');
    await sure();
    await press('pages-select');
    await tick('e5');
    const at = $('[data-page="e5"] input')!;
    at.focus();
    await act(async () => {
      land();
      await new Promise((r) => setTimeout(r, 30));
    });
    assert.deepEqual([rows(), list()!.querySelector('[role="status"]')!.textContent], [['a1', 'e5'], '1 selected']);
    assert.ok(document.activeElement === at);
  });

  it('puts the focus on the first tick in sight, not on one scrolled away', async () => {
    await pane();
    // the head down to 100, each line 40 high, the first two scrolled past it
    const box = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      const i = rows().indexOf(this.closest('[data-page]')?.getAttribute('data-page') ?? '');
      return i < 0 ? new DOMRect(0, 60, 300, 40) : new DOMRect(0, 25 + 40 * i, 300, 20);
    });
    onTestFinished(() => {
      box.mockRestore();
    });
    await press('pages-select');
    assert.ok(document.activeElement === $('[data-page="e5"] input'));
  });

  it('leaves the times of the others and how many are new as they were', async () => {
    shelf.personal[0].at += 5000;
    await pane();
    const [, , last] = times();
    await remove('b2'); // the newest
    await sure();
    await remove('a1');
    await sure();
    assert.deepEqual([rows(), times()], [['e5'], [last]]);
    await press('topics-fold');
    const unfold = (): string | null => $('[data-action="pages-unfold"]')!.getAttribute('aria-label');
    assert.equal(unfold(), 'Show the pages');
    shelf.personal = [{ ...page('d4', 'Just made'), at: Date.now() }, ...shelf.personal];
    await told(8);
    assert.equal(unfold(), 'Show the pages, 1 new');
    shelf.personal.pop(); // deleted on another device
    await told(9);
    assert.equal(unfold(), 'Show the pages, 1 new');
  });

  it('says which could not be deleted, and keeps it', async () => {
    const said = vi.spyOn(notify, 'showToast').mockImplementation(() => {});
    refused = ['a1'];
    await pane();
    await press('pages-select');
    await tick('a1');
    await tick('e5');
    await press('pages-delete');
    await sure();
    assert.deepEqual([rows(), said.mock.calls], [['b2', 'a1'], [['Could not delete 1 of 2 pages', 'a full disk']]]);
    assert.ok(!$('[data-page] input'));
    said.mockRestore();
  });

  it('asks nothing of one that went meanwhile', async () => {
    await pane();
    await press('pages-select');
    await tick('a1');
    await tick('b2');
    shelf.personal = shelf.personal.filter((p) => p.id !== 'a1');
    await told(5);
    assert.match(list()!.textContent!, /^✕?1 selected/);
    await press('pages-delete');
    assert.deepEqual(asked(), ['Three layouts']);
    await answer(() => $('#cf-cancel')!.click());
    shelf.personal = [];
    await told(6);
    assert.match(list()!.textContent!, /^0 selectedDelete…No pages yet/);
  });

  // a phone's: its Back is the browser's
  it.each([
    ["is a phone's Pages tab, on the Desk on show", sheet, () => !!$('[data-topic-sheet]')],
    ["is on a stopped Desk's screen", stopped, () => !!$('#btn-desk-start')],
  ] as const)(
    '%s: a version opened, one deleted; Back closes what it asks alone, deleting nothing',
    async (_, open, there) => {
      const at = location.href;
      await open('work');
      shelf.work = [page('c3', "Work's own", 2), page('f6', 'Coverage')];
      await told(5);
      await fire(() => more('c3').click());
      assert.deepEqual([menu()!.querySelector('a')!.getAttribute('href'), rows()], ['/page/c3/1', ['c3', 'f6']]);
      await fire(() => more('c3').click());
      await remove('c3');
      assert.deepEqual(asked(), ["Work's own"]);
      await answer(() => history.back());
      assert.deepEqual([asked(), rows(), deleted, there(), location.href], [null, ['c3', 'f6'], [], true, at]);
      await remove('c3');
      await sure();
      assert.deepEqual([deleted, rows(), there()], [['work c3'], ['f6'], true]);
      await fire(() => topicList.close());
    },
  );

  it("closes one thing an Escape in a phone's sheet: a ⋯, the ticks, what it asks, then the sheet", async () => {
    shelf.work.push(page('f6', 'Coverage'));
    await sheet('work');
    const on = (): unknown[] => [!!$('[data-topic-sheet]'), !!menu(), !!$('[data-page] input'), asked()];
    await fire(() => more('c3').click());
    await key('Escape', menu()!);
    assert.deepEqual(on(), [true, false, false, null]);
    await press('pages-select');
    await key('Escape');
    assert.deepEqual(on(), [true, false, false, null]);
    await remove('c3');
    await answer(() => void key('Escape'));
    assert.deepEqual([on(), deleted], [[true, false, false, null], []]);
    await answer(() => void key('Escape'));
    assert.deepEqual(on(), [false, false, false, null]);
  });

  it('leaves nothing behind in the history: a Forward onto what it asked, or its Desk stopping under it', async () => {
    await sheet('work');
    await remove('c3');
    await answer(() => history.back());
    const landed = (): Promise<void> => act(() => new Promise<void>((r) => void setTimeout(r, 60)));
    history.forward();
    await landed();
    assert.deepEqual([asked(), history.state.confirm, !!$('[data-topic-sheet]')], [null, undefined, true]);
    await remove('c3');
    await fire(() => topicList.close(false)); // as its unmount does
    await landed();
    assert.deepEqual([asked(), topicList.get(), !!$('[data-topic-sheet]')], [null, null, false]);
    assert.deepEqual(deleted, []);
  });

  it("goes from a stopped Desk's screen with its last page, and from a phone's tab never", async () => {
    await stopped('work');
    await remove('c3');
    await sure();
    assert.deepEqual([deleted, !!list(), !!$('#btn-desk-start')], [['work c3'], false, true]);
    await unmount();
    await sheet('work');
    assert.match(list()!.textContent!, /^No pages yet/);
    await fire(() => topicList.close());
  });
});
