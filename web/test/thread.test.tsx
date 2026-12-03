// @vitest-environment happy-dom
// A worker's thread beside a Desk's chat on a PC (ui/Thread.tsx), and the chat's side of it (ui/ChatLog.tsx): its names
// opening the thread they are in, collapsing its threads (a line per worker event, "N replies"); the Desk column's Thread
// and Ended today (ui/DeskPanel.tsx). The recorded State: personal runs (hl:personal), its account's p3 is w-review (done).
import { afterEach, beforeEach, describe, it, vi } from 'vitest';
import assert from 'node:assert/strict';
import { act } from 'react';
import { draftKey, getDraft, threadDraftKey } from '../src/drafts.ts';
import { closeThread, emit, openThread, setAppState, setThreadsCollapsed, store } from '../src/store.ts';
import { WIDE_QUERY } from '../src/theme.ts';
import type { TimelineItem } from '../src/transcript.ts';
import type { AppState, HeadlessOutgoing } from '../src/types.ts';
import { createChatLog, type ChatLog } from '../src/ui/ChatLog.tsx';
import { closeDeskDrawer, DeskDrawer, openDeskDrawer } from '../src/ui/DeskDrawer.tsx';
import { DeskPanel } from '../src/ui/DeskPanel.tsx';
import { previewImage } from '../src/ui/Modals.tsx';
import { ThreadPane } from '../src/ui/Thread.tsx';
import { state as recorded } from './contract.gen.ts';
import { fakeMedia, fire, render } from './render.ts';

const today = new Date().setHours(9, 0, 0, 0);
const u = (text: string, min: number): TimelineItem => ({ kind: 'user', text, sidechain: false, ts: today + min * 60_000 });
const a = (text: string, min: number): TimelineItem => ({ kind: 'assistant', text, sidechain: false, ts: today + min * 60_000 });
const START = '[yoicks] started w-review (pane p3) in /src/a; delivered to w-review: go';
const CHAT = [
  u('Review PR #1.', 1),
  u(START, 2),
  a('<!-- thread w-review: opened PR #1, CI green -->\nIt waits for the event now.', 3),
  a('<!-- thread w-review -->\nCI is running.', 4),
  a('<!-- thread w-review, w-docs -->\nBoth touch render.ts.', 5),
  a('Today\'s limits are fine.', 6),
];

let log: ChatLog | null = null;
let chat: HTMLElement;
let pane: HTMLElement;
const unmounts: (() => Promise<void>)[] = [];
let setWide: (on: boolean) => Promise<void>;

/** Desk personal on show, its chat drawn from `items` (its workers' threads), the thread pane beside it. */
async function desk(items: TimelineItem[], state: AppState = structuredClone(recorded), reply?: (quote: string) => void): Promise<void> {
  setAppState(state);
  location.hash = '#/desk/personal';
  store.view.deskMode = true;
  store.view.activePaneId = 'hl:personal';
  chat = document.body.appendChild(document.createElement('div'));
  await act(async () => { log = createChatLog(chat, { desk: true, threads: 'personal', reply }); log.reset(items); });
  const r = await render(<ThreadPane desk="personal" covered={false} />);
  pane = r.container;
  unmounts.push(r.unmount);
}
const $ = (el: ParentNode, sel: string): HTMLElement | null => el.querySelector<HTMLElement>(sel);
const texts = (el: ParentNode, sel: string): string[] => [...el.querySelectorAll<HTMLElement>(sel)].map((e) => e.textContent!.trim());

beforeEach(() => {
  setWide = fakeMedia(WIDE_QUERY, true);
  vi.stubGlobal('fetch', () => Promise.resolve({ ok: true, status: 200, json: async () => ({ ok: true }) }));
});
afterEach(async () => {
  for (const un of unmounts.splice(0)) await un();
  await act(async () => { log?.destroy(); await Promise.resolve(); });
  log = null;
  chat.remove();
  closeThread();
  setThreadsCollapsed(false);
  setAppState(null);
  store.view.deskMode = false;
  store.view.activePaneId = null;
  vi.unstubAllGlobals();
});

describe('a worker\'s thread beside the Desk\'s chat', () => {
  it('opens from a worker\'s name in the chat: its posts and notices, a post about several as a line pointing at the chat; ✕ closes it', async () => {
    await desk(CHAT);
    assert.ok($(pane, '#thread-pane') === null, 'none open');
    // show all (the default): everything in the chat, the summary on top of its post
    assert.equal(chat.querySelectorAll('.chat-assistant').length, 4);
    await fire(() => $(chat, '.chat-thread [data-agent="w-review"]')!.click());
    assert.deepEqual({ ...store.thread, seq: 0 }, { desk: 'personal', key: 'w-review', at: null, seq: 0 });
    assert.equal($(pane, '#thread-name')!.textContent, 'w-review');
    assert.ok($(pane, '#thread-pane [data-action="thread-screen"]'), 'running: its screen in reach');
    assert.equal($(pane, '#thread-pane > [role="separator"]')?.getAttribute('aria-controls'), 'thread-pane', 'its handle on its edge (ui/Resize.tsx)');
    assert.deepEqual(texts(pane, '#thread-log > [data-thread-item]').map((t) => t.slice(0, 22)),
      [START.slice(0, 22), 'w-reviewopened PR #1, ', 'CI is running.', '↗ In the Desk chat · 0'], 'in its order, no tag');
    assert.ok(!pane.textContent!.includes('<!--'));
    assert.ok($(pane, '[data-thread-ref]')!.textContent!.includes('Both touch render.ts.'));
    await fire(() => $(pane, '#btn-thread-close')!.click());
    assert.equal(store.thread, null);
    assert.ok($(pane, '#thread-pane') === null);
  });

  it('collapses the chat\'s threads: a line per worker event with what its thread has after it, which opens it there', async () => {
    await desk(CHAT);
    await act(async () => setThreadsCollapsed(true));
    // its start (with its purpose, the State's) and its post's summary; under each what its thread has after it, up to the next
    assert.deepEqual(texts(chat, '.chat-event .truncate'), ['w-review started — レビューの指摘を直す', 'w-review opened PR #1, CI green']);
    assert.deepEqual(texts(chat, '.chat-event .chat-replies'), ['Open thread', '1 replylast 09:04']);
    assert.ok(!chat.textContent!.includes('CI is running.'), 'a follow-up: its thread\'s alone');
    assert.ok(chat.textContent!.includes('Both touch render.ts.') && chat.textContent!.includes('Today\'s limits are fine.'), 'several workers\', and nobody\'s: in full');
    await fire(() => chat.querySelectorAll<HTMLElement>('.chat-event [data-action="thread-replies"]')[1].click());
    assert.equal(store.thread?.at, 1, 'at its post');
    assert.ok($(pane, '[data-thread-item="1"][data-at]'), 'outlined');
    assert.equal(chat.querySelectorAll('.chat-event[data-open]').length, 2, 'its thread\'s lines marked while it is open');
    // a phone's width: everything again (no thread to open there)
    await setWide(false);
    assert.equal(chat.querySelectorAll('.chat-event').length, 0);
    assert.ok(chat.textContent!.includes('CI is running.'));
  });

  it('closes on Escape, not while something over it takes it', async () => {
    await desk(CHAT);
    await fire(() => $(chat, '.chat-thread [data-agent="w-review"]')!.click());
    const esc = (): boolean => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    const menu = document.body.appendChild(Object.assign(document.createElement('div'), { role: 'menu' }));
    menu.setAttribute('role', 'menu');
    await fire(esc);
    assert.ok(store.thread, 'a menu open: its Escape');
    menu.remove();
    const field = document.body.appendChild(document.createElement('textarea')); // the composer, a question's Type something
    field.focus();
    await fire(esc);
    assert.ok(store.thread, 'typed in a field outside it: the field\'s');
    field.remove();
    await fire(esc);
    assert.equal(store.thread, null);
  });

  it('opens a name used again in the thread its post is in: an earlier one ended', async () => {
    const again = '[yoicks] started w-review (pane p3) in /src/b; delivered to w-review: go';
    // a wake-up telling of it and of a worker nobody knows: a turn cut in two, which the chat shows whole
    const woke = '[yoicks] w-review: working → done\n[yoicks] w-other: working → done';
    await desk([u(START, 1), a('<!-- thread w-review: first job done -->\nok', 2), u(woke, 2), u(again, 3), a('<!-- thread w-review: second job started -->\nok', 4)]);
    const notice = chat.querySelectorAll<HTMLElement>('.chat-notice-agent[data-agent="w-review"]')[1]; // the wake-up's ([0]: its first start's)
    assert.ok(notice.closest('.chat-notice')!.textContent!.includes('working → done'), 'the wake-up\'s notice');
    await fire(() => notice.click());
    assert.equal(store.thread?.key, 'w-review', 'a turn cut in pieces: the thread its piece went to');
    const heads = chat.querySelectorAll<HTMLElement>('.chat-thread [data-agent="w-review"]');
    assert.equal(heads[0].querySelector('.status-dot')!.getAttribute('data-status'), 'stopped', 'its worker is gone');
    assert.equal(heads[1].querySelector('.status-dot')!.getAttribute('data-status'), 'done', 'the State\'s');
    await fire(() => heads[0].click());
    assert.equal(store.thread?.key, 'w-review');
    assert.ok($(pane, '[data-ended]'), 'ended');
    assert.ok($(pane, '[data-action="thread-screen"]') === null, 'nothing to show of it');
    await fire(() => heads[1].click());
    assert.equal(store.thread?.key, 'w-review#2');
    assert.ok($(pane, '[data-ended]') === null);
  });

  it('points at a post about several workers in the chat, even one that is its tag alone', async () => {
    await desk([u(START, 1), a('<!-- thread w-review, w-docs -->', 2)]);
    await fire(() => $(chat, '.chat-notice-agent[data-agent="w-review"]')!.click());
    assert.deepEqual(texts(pane, '[data-thread-ref] .mantine-Text-root:last-child'), ['w-review, w-docs'], 'no words: its names');
    assert.equal($(pane, '[data-thread-ref]')!.tagName, 'DIV', 'nothing to find it by in the chat: no button');
  });

  it("a blocked worker's: no card of its question (the Desk's chat has it), a line that takes the chat there", async () => {
    const s = structuredClone(recorded);
    s.workspaces.flatMap((w) => w.tabs).flatMap((t) => t.panes).find((p) => p.paneId === 'p3')!.agent!.status = 'blocked';
    await desk([...CHAT, u('[yoicks] w-review: working → blocked', 7)], s);
    await fire(() => openThread('personal', 'w-review'));
    assert.deepEqual(texts(pane, '#thread-log > [data-thread-item]').at(-1), '[yoicks] w-review: working → blocked');
    assert.ok($(pane, '[data-question-card]') === null, 'no second card');
    assert.equal($(pane, '[data-thread-asks]')!.textContent, 'Waiting on youAnswer in the chat');
    await fire(() => $(pane, '[data-action="thread-answer"]')!.click());
    assert.equal(location.hash, '#/pane/p3', 'no card on show here: its drawer (nav.ts\'s answerAgent)');
    await fire(() => setAppState(structuredClone(recorded)));
    assert.ok($(pane, '[data-thread-asks]') === null, 'moved on: no line');
  });
});

describe('a worker\'s thread on a phone', () => {
  const popped = (): Promise<void> => new Promise((r) => { addEventListener('popstate', () => r(), { once: true }); });
  /** the phone's Back, or what goes back (`by`), landed */
  async function back(by: () => void = () => history.back()): Promise<void> {
    const moved = popped();
    await fire(by);
    await act(() => moved);
  }
  beforeEach(() => setWide(false));

  it('is a sheet over the chat, on a history entry of its own: the same thread and composer, Screen but no herdr ↗; ← and Back close it', async () => {
    await desk(CHAT);
    const seqs: number[] = [];
    for (const close of [() => $(pane, '#btn-thread-close')!.click(), () => history.back()]) {
      await fire(() => $(chat, '.chat-thread [data-agent="w-review"]')!.click());
      seqs.push(store.thread!.seq);
      assert.equal(store.thread?.key, 'w-review');
      assert.ok($(pane, '.thread-sheet #thread-pane'), 'a sheet');
      assert.equal($(pane, '.thread-sheet')!.getAttribute('aria-label'), 'Thread: w-review', 'named by its worker');
      assert.equal(typeof history.state?.thread, 'number', 'its own entry');
      assert.equal($(pane, '#thread-name')!.textContent, 'w-review');
      assert.equal(pane.querySelectorAll('#thread-log > [data-thread-item]').length, 4, 'what the PC shows');
      assert.ok($(pane, '[data-action="thread-screen"]') && $(pane, '[data-action="thread-herdr"]') === null, "its Screen; herdr ↗ is a PC's");
      assert.ok($(pane, '[role="separator"]') === null, "no handle: a PC's");
      assert.ok($(pane, '#thread-input'), 'its composer');
      assert.equal($(pane, '#btn-thread-close')!.getAttribute('aria-label'), 'Back to the chat');
      await back(close);
      assert.ok(store.thread === null && $(pane, '#thread-pane') === null, 'closed');
      assert.ok(history.state?.thread === undefined && location.hash === '#/desk/personal', 'its entry taken back off, the Desk under it');
    }
    assert.ok(seqs[1] > seqs[0], 'a new seq at each open, a close between too');
  });

  it('goes as its Screen opens the agent, and comes back as Back closes that', async () => {
    await desk(CHAT);
    await fire(() => $(chat, '.chat-thread [data-agent="w-review"]')!.click());
    const hashed = new Promise((r) => { addEventListener('hashchange', r, { once: true }); });
    // a browser's new entry has no state (happy-dom's keeps the one before): taken off in the same task, before its hashchange
    await fire(() => { $(pane, '[data-action="thread-screen"]')!.click(); history.replaceState(null, ''); });
    await act(() => hashed);
    assert.ok(location.hash === '#/pane/p3' && store.thread === null && $(pane, '#thread-pane') === null, "the agent's route: the thread gone");
    await back();
    assert.equal(store.thread?.key, 'w-review', 'Back: the thread again');
    assert.ok($(pane, '.thread-sheet #thread-pane'));
    await back(() => $(pane, '#btn-thread-close')!.click());
    assert.ok(store.thread === null && location.hash === '#/desk/personal');
  });

  it('comes back as the thread it showed last, another having taken the first one\'s place', async () => {
    await desk(CHAT);
    await fire(() => $(chat, '.chat-thread [data-agent="w-review"]')!.click());
    await fire(() => openThread('personal', 'w-docs')); // a name in it opens another
    const hashed = new Promise((r) => { addEventListener('hashchange', r, { once: true }); });
    location.hash = '#/pane/p3'; // left for a route
    history.replaceState(null, '');
    await act(() => hashed);
    assert.equal(store.thread, null);
    await back();
    assert.equal(store.thread?.key, 'w-docs', 'Back: the one it showed');
    await back(() => $(pane, '#btn-thread-close')!.click());
  });

  it('opened from the drawer of Desks hides it, which Back shows again', async () => {
    await desk(CHAT);
    const r = await render(<DeskDrawer desk="personal" dot={null} />);
    unmounts.push(r.unmount);
    const drawer = (): HTMLElement | null => $(r.container, '[data-desk-drawer]');
    await fire(() => openDeskDrawer('personal'));
    await fire(() => $(r.container, '.agent-row[data-pane-id="p3"]')!.click()); // its menu: Thread first
    await fire(() => $(r.container, '[data-agent-more="p3"] [data-action="thread"]')!.click());
    assert.ok(store.thread?.key === 'w-review' && $(pane, '.thread-sheet #thread-pane'), 'the thread');
    assert.ok(drawer() === null && typeof history.state?.thread === 'number', 'over the drawer, which it hides');
    await back();
    assert.ok(store.thread === null && drawer(), 'Back: the drawer again');
    assert.equal(typeof history.state?.deskDrawer, 'number');
    await back(() => closeDeskDrawer());
    assert.ok(drawer() === null && location.hash === '#/desk/personal');
  });

  /** the Desk's chat on screen, as the app has it (#screen), taken away after the test */
  function onScreen(): HTMLElement {
    const screen = document.createElement('main');
    screen.id = 'screen';
    chat.replaceWith(screen);
    screen.append(chat);
    chat.classList.add('chat-log');
    unmounts.push(async () => { screen.remove(); });
    return screen;
  }

  it("a blocked worker's Answer in the chat closes the sheet, and the drawer of Desks it came from, then opens the chat's card", async () => {
    const s = structuredClone(recorded);
    s.workspaces.flatMap((w) => w.tabs).flatMap((t) => t.panes).find((p) => p.paneId === 'p3')!.agent!.status = 'blocked';
    await desk([...CHAT, u('[yoicks] w-review: working → blocked', 7)], s);
    const card = onScreen().appendChild(document.createElement('div')); // its card in the chat (ui/QuestionCard.tsx)
    card.dataset.questionCard = 'p3';
    let answered = 0;
    card.addEventListener('answer', () => { answered++; });
    const r = await render(<DeskDrawer desk="personal" dot={null} />);
    unmounts.push(r.unmount);
    await fire(() => openDeskDrawer('personal'));
    await fire(() => openThread('personal', 'w-review')); // from the drawer, as its row's Thread
    assert.ok($(r.container, '[data-desk-drawer]') === null && $(pane, '.thread-sheet [data-thread-asks]'));
    const twice = new Promise<void>((done) => { let n = 0; const on = (): void => { if (++n === 2) { removeEventListener('popstate', on); done(); } }; addEventListener('popstate', on); });
    await fire(() => $(pane, '[data-action="thread-answer"]')!.click());
    await act(() => twice);
    await act(() => new Promise((f) => requestAnimationFrame(() => f(null))));
    assert.ok(store.thread === null && $(r.container, '[data-desk-drawer]') === null, 'both gone');
    assert.ok(location.hash === '#/desk/personal' && history.state?.thread === undefined && history.state?.deskDrawer === undefined, "on the chat's entry");
    assert.equal(answered, 1, 'the card opened');
  });

  it('brings a post about several workers into view in the chat, the sheet closing over it, and the drawer of Desks it came from', async () => {
    await desk(CHAT, undefined, () => {}); // its Reply: each post's quote, which finds it
    onScreen();
    await fire(() => $(chat, '.chat-thread [data-agent="w-review"]')!.click());
    Element.prototype.scrollIntoView ??= () => {};
    await back(() => $(pane, '[data-thread-ref]')!.click());
    assert.ok(store.thread === null && history.state?.thread === undefined);
    assert.ok(chat.querySelector('[data-flash]'), 'marked in the chat');
    // opened from the drawer: onto the chat, not the drawer again
    const r = await render(<DeskDrawer desk="personal" dot={null} />);
    unmounts.push(r.unmount);
    await fire(() => openDeskDrawer('personal'));
    await fire(() => $(r.container, '.agent-row[data-pane-id="p3"]')!.click());
    await fire(() => $(r.container, '[data-agent-more="p3"] [data-action="thread"]')!.click());
    const twice = new Promise<void>((done) => { let n = 0; const on = (): void => { if (++n === 2) { removeEventListener('popstate', on); done(); } }; addEventListener('popstate', on); });
    await fire(() => $(pane, '[data-thread-ref]')!.click());
    await act(() => twice);
    assert.ok(store.thread === null && $(r.container, '[data-desk-drawer]') === null, 'both gone');
    assert.ok(history.state?.thread === undefined && history.state?.deskDrawer === undefined && location.hash === '#/desk/personal', 'on the chat\'s entry');
  });

  it('stays under an image previewed from it, Back and Forward over the preview', async () => {
    await desk(CHAT);
    await fire(() => $(chat, '.chat-thread [data-agent="w-review"]')!.click());
    await fire(() => previewImage('data:image/png;base64,x', 'image'));
    await back(); // the preview closes
    assert.equal(store.thread?.key, 'w-review');
    await back(() => history.forward()); // the preview again
    assert.ok(typeof history.state?.imagePreview === 'number' && store.thread?.key === 'w-review', 'the thread still under it');
    await back();
    await back(() => $(pane, '#btn-thread-close')!.click());
    assert.equal(store.thread, null);
  });

  it("a PC's open thread closes as the window narrows, with no entry made for it, nor at the next State", async () => {
    await setWide(true);
    await desk(CHAT);
    await fire(() => $(chat, '.chat-thread [data-agent="w-review"]')!.click());
    assert.ok(store.thread && history.state?.thread === undefined, "a PC's: no entry");
    await setWide(false);
    assert.ok(store.thread === null && $(pane, '#thread-pane') === null, 'closed');
    await fire(() => emit());
    assert.ok(history.state?.thread === undefined && location.hash === '#/desk/personal', 'no entry, the Desk as it was');
  });
});

describe('replying in a thread', () => {
  const QUOTE = '> Agent: w-review — レビューの指摘を直す (pane p3, done)';
  let posts: { url: string; body: unknown }[];
  beforeEach(() => {
    posts = [];
    store.seenDone = {};
    vi.stubGlobal('fetch', (url: string, init: RequestInit = {}) => {
      if (init.method === 'POST') posts.push({ url, body: JSON.parse(String(init.body)) });
      return Promise.resolve({ ok: true, status: 200, json: async () => ({ ok: true }) });
    });
  });
  afterEach(() => localStorage.clear());
  const field = (): HTMLTextAreaElement => $(pane, '#thread-input') as HTMLTextAreaElement;
  const type = (text: string): Promise<void> => fire(() => { field().value = text; field().dispatchEvent(new Event('input', { bubbles: true })); });
  const send = (): Promise<void> => act(async () => { $(pane, '#btn-thread-send')!.click(); await new Promise((r) => setTimeout(r, 0)); });
  /** personal's State with `outbox` its messages not in its transcript yet */
  const withOutbox = (outbox: HeadlessOutgoing[]): AppState => {
    const s = structuredClone(recorded);
    s.orchestrators.find((o) => o.name === 'personal')!.headless!.outbox = outbox;
    return s;
  };
  const entry = (text: string): HeadlessOutgoing => ({ id: `id-${text.length}`, text, images: 0, at: today + 10 * 60_000, state: 'queued' });

  it('sends to the Desk after the worker\'s quote, which the line over it shows, from a draft of its own', async () => {
    await desk(CHAT);
    await fire(() => openThread('personal', 'w-review'));
    assert.equal($(pane, '[data-thread-quote]')!.textContent, `Sent to the Desk, not to w-review, as ${QUOTE}`);
    assert.equal(field().placeholder, 'Message Personal about w-review…'); // its label
    await type('Rebase it on main.');
    assert.equal(getDraft(threadDraftKey('personal', 'p3')), 'Rebase it on main.');
    assert.equal(getDraft(draftKey('', 'personal')), '', 'the Desk\'s own composer\'s is apart');
    // closed and opened again: its draft
    await fire(closeThread);
    await fire(() => openThread('personal', 'w-review'));
    assert.equal(field().value, 'Rebase it on main.');
    await send();
    assert.deepEqual(posts, [{ url: '/api/orchestrators/personal/send', body: { text: `${QUOTE}\n\nRebase it on main.` } }]);
    assert.equal(field().value, '');
    assert.equal(getDraft(threadDraftKey('personal', 'p3')), '');
    // the Desk's chat too: its line after the quote, and the box off again
    await type('Merge it once green.');
    await fire(() => ($(pane, 'input[data-field="thread-also"]') as HTMLInputElement).click());
    await send();
    assert.deepEqual(posts[1].body, { text: `${QUOTE}\n\n> Also in the Desk chat\n\nMerge it once green.` });
    assert.equal(($(pane, 'input[data-field="thread-also"]') as HTMLInputElement).checked, false);
  });

  it('shows a reply waiting in its thread; a chat collapsing its threads counts it under the thread\'s line, unless it shows it too', async () => {
    const mine = entry(`${QUOTE}\n\nRebase it.`);
    const also = entry(`${QUOTE}\n\n> Also in the Desk chat\n\nAnd merge it.`);
    const other = entry('Anything else today?');
    await desk(CHAT, withOutbox([mine, also, other]));
    await act(async () => { log!.outbox([mine, also, other]); setThreadsCollapsed(true); });
    await fire(() => openThread('personal', 'w-review'));
    assert.deepEqual(texts(pane, '[data-outbox="queued"] .chat-md'), ['Rebase it.', 'And merge it.'], 'its own, waiting; not the other');
    assert.deepEqual(texts(chat, '[data-outbox="queued"] .chat-md'), ['And merge it.', 'Anything else today?'], 'the chat\'s: not the one its thread\'s alone');
    assert.deepEqual(texts(chat, '.chat-event .chat-replies'), ['Open thread', '3 replieslast 09:10']);
    // in the transcript now: there as items, counted once
    await act(async () => log!.append([{ ...u(mine.text, 11), id: mine.id }, { ...u(also.text, 12), id: also.id }]));
    assert.deepEqual(texts(pane, '[data-outbox]'), []);
    assert.deepEqual(texts(chat, '.chat-event .chat-replies'), ['Open thread', '3 replieslast 09:12']);
  });

  it('keeps a reply in sight in a chat collapsing its threads once it was not sent, with its Resend, uncounted', async () => {
    const lost = { ...entry(`${QUOTE}\n\nRebase it.`), state: 'undelivered' as const };
    await desk(CHAT, withOutbox([lost]));
    await act(async () => { log!.outbox([lost]); setThreadsCollapsed(true); });
    assert.deepEqual(texts(chat, '[data-outbox="undelivered"] .chat-md'), ['Rebase it.']);
    assert.equal($(chat, '[data-outbox="undelivered"] [data-note]')!.textContent, 'Not sent'); // its Resend beside it: pane-view's
    assert.deepEqual(texts(chat, '.chat-event .chat-replies'), ['Open thread', '1 replylast 09:04']);
    await fire(() => openThread('personal', 'w-review'));
    assert.ok($(pane, '[data-outbox="undelivered"] [data-action="resend"]'), 'in its thread too');
  });

  it('is locked while the Desk\'s question is open; a thread whose worker ended has none', async () => {
    const s = structuredClone(recorded);
    s.orchestrators.find((o) => o.name === 'personal')!.headless!.pending = { id: 'q1', questions: [] };
    await desk([u(START, 1), a('<!-- thread w-review: done -->\nok', 2), u('[yoicks] started w-review (pane p3) in /src/b; delivered to w-review: go', 3)], s);
    await fire(() => openThread('personal', 'w-review#2'));
    assert.ok(field().disabled && ($(pane, '#btn-thread-send') as HTMLButtonElement).disabled);
    await fire(() => openThread('personal', 'w-review'));
    assert.ok($(pane, '#thread-input') === null, 'an earlier run: nobody to ask about');
    assert.equal($(pane, '[data-thread-note]')!.textContent, 'Its worker has ended: write about it in the Desk\'s chat.');
  });
});

describe('the Desk column\'s threads', () => {
  it('has its agents\' Thread, the row marked while open (again: closed), and the workers ended today', async () => {
    await desk([...CHAT, u('[yoicks] started w-gone (pane p9) in /src/c; delivered to w-gone: go', 7), u('[yoicks] w-gone: working → done', 8)]);
    const r = await render(<DeskPanel name="personal" />);
    unmounts.push(r.unmount);
    const row = $(r.container, '.agent-row[data-pane-id="p3"]')!;
    const icon = (): HTMLElement => $(r.container, '.agent-row[data-pane-id="p3"] [data-action="agent-thread"]')!;
    assert.ok(icon(), 'its action on the row');
    assert.ok($(r.container, '.agent-row[data-pane-id="p1"] [data-action="agent-thread"]') === null, 'no herdr name: none');
    await fire(() => icon().click());
    assert.equal(store.thread?.key, 'w-review');
    assert.ok(row.hasAttribute('data-thread-open'));
    await fire(() => row.click());
    assert.equal($(r.container, '[data-agent-more="p3"] [data-action]')!.textContent, 'Close thread', 'first in its menu');
    await fire(() => icon().click());
    assert.equal(store.thread, null);
    assert.deepEqual(texts(r.container, '[data-thread-ended]'), ['w-gone ›']);
    await fire(() => $(r.container, '[data-thread-ended="w-gone"]')!.click());
    assert.equal(store.thread?.key, 'w-gone');
  });

  it('opens a running agent\'s thread before the chat has anything of it: running, nothing in it yet', async () => {
    await desk([u('Hello.', 1)]);
    const r = await render(<DeskPanel name="personal" />);
    unmounts.push(r.unmount);
    await fire(() => $(r.container, '.agent-row[data-pane-id="p3"] [data-action="agent-thread"]')!.click());
    assert.equal(store.thread?.key, 'w-review');
    assert.ok($(pane, '[data-action="thread-screen"]') && $(pane, '[data-ended]') === null, 'running, not ended');
    assert.equal($(pane, '#thread-log .chat-empty')!.textContent, 'Nothing about w-review in this chat yet.');
  });
});
