// @vitest-environment happy-dom
// A worker's thread beside a Desk's chat on a PC (ui/Thread.tsx), and the chat's side of it (ui/ChatLog.tsx): its names
// opening the thread they are in, collapsing its threads (a line per worker event, "N replies"); the Desk column's Thread
// and Ended today (ui/DeskPanel.tsx). The recorded State: personal runs (hl:personal), its account's p3 is w-review (done).
import { afterEach, beforeEach, describe, it, vi } from 'vitest';
import assert from 'node:assert/strict';
import { act } from 'react';
import { closeThread, setAppState, setThreadsCollapsed, store } from '../src/store.ts';
import { WIDE_QUERY } from '../src/theme.ts';
import type { TimelineItem } from '../src/transcript.ts';
import type { AppState } from '../src/types.ts';
import { createChatLog, type ChatLog } from '../src/ui/ChatLog.tsx';
import { DeskPanel } from '../src/ui/DeskPanel.tsx';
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
async function desk(items: TimelineItem[], state: AppState = structuredClone(recorded)): Promise<void> {
  setAppState(state);
  location.hash = '#/desk/personal';
  store.view.deskMode = true;
  store.view.activePaneId = 'hl:personal';
  chat = document.body.appendChild(document.createElement('div'));
  await act(async () => { log = createChatLog(chat, { desk: true, threads: 'personal' }); log.reset(items); });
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

  it('on a phone a worker\'s name opens the agent, no thread', async () => {
    await setWide(false);
    await desk(CHAT);
    await fire(() => $(chat, '.chat-thread [data-agent="w-review"]')!.click());
    assert.equal(store.thread, null);
    assert.equal(location.hash, '#/pane/p3');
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
