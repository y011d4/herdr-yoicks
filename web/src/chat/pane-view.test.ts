// @vitest-environment happy-dom

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, onTestFinished, vi } from 'vitest';
import { holdBridge, type Req, sent } from '../../test/bridge.ts';
import { said, user } from '../../test/chat.ts';
import { messages, read, state, transcript } from '../../test/contract.gen.ts';
import { fire } from '../../test/render.ts';
import { promptIdentity } from '../questions/prompt.ts';
import { clearToasts, getToasts } from '../shared/notify.ts';
import { setAppState, setTopic, store } from '../shared/store.ts';
import type { TimelineItem } from '../transcript.ts';
import type { AgentStatus, OrchestratorView, WsMessage } from '../types.ts';
import { createChatLog } from './ChatLog.tsx';
import { createPaneView, type PanelPrompt, type PaneView } from './pane-view.ts';

// The socket: the test delivers messages to whoever listens (pane-view.ts subscribes itself).
const wsListeners = new Set<(msg: WsMessage) => void>();
vi.mock('../shared/ws.ts', () => ({
  onWsMessage: (fn: (msg: WsMessage) => void) => {
    wsListeners.add(fn);
    return () => {
      wsListeners.delete(fn);
    };
  },
  wsSendWatch: () => {},
}));
const push = (msg: WsMessage) => {
  for (const fn of wsListeners) fn(msg);
};
const SESSION = transcript[0].sessionId!;
const items = (paneId: string, list: TimelineItem[], cursor: number, reset = false, sessionId = SESSION): void =>
  push({ type: 'transcript_items', paneId, available: true, sessionId, items: list, cursor, reset });
const lines = (word: string) => ({ ansi: Array.from({ length: 40 }, (_, i) => `${word}-${i}`).join('\n') });

let reqs: Req[];
const flush = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};
/** Answers the first open request whose "METHOD url" contains `match`, and lets the app go on. */
async function answer(match: string, body: unknown, status = 200): Promise<void> {
  const r = reqs.find((q) => !q.answered && `${q.method} ${q.url}`.includes(match));
  assert.ok(
    r,
    `no open request ${match} (open: ${reqs
      .filter((q) => !q.answered)
      .map((q) => `${q.method} ${q.url}`)
      .join(', ')})`,
  );
  r.answered = true;
  r.answer(status, body);
  await flush();
}
const count = (match: string) => reqs.filter((q) => `${q.method} ${q.url}`.includes(match)).length;
const waiting = (match: string) => reqs.filter((q) => !q.answered && q.url.startsWith(match));

const PROMPT = 'GET /api/panes/p6/read?source=visible&format=ansi';
const ASK = [
  '─'.repeat(28),
  ' ☐ Fruit',
  'Pick a fruit',
  '',
  '❯ 1. apple',
  '  2. banana',
  '  3. cherry',
  'Enter to select · ↑/↓ to navigate · Esc to cancel',
].join('\n');

let container: HTMLElement;
let view: PaneView;
let calls: { toggle: boolean[]; modes: number; prompt: Array<PanelPrompt | null>; jump: string[] };
function open(paneId: string, extra: Partial<Parameters<typeof createPaneView>[2]> = {}): void {
  calls = { toggle: [], modes: 0, prompt: [], jump: [] };
  view = createPaneView(container, paneId, {
    showToggle: (v) => calls.toggle.push(v),
    modeChanged: () => calls.modes++,
    prompt: (p) => calls.prompt.push(p),
    jump: (away, unread) => calls.jump.push(away ? (unread ? 'away+new' : 'away') : 'end'),
    chatLog: createChatLog,
    ...extra,
  });
}
async function openChat(paneId = 'p1'): Promise<void> {
  open(paneId);
  await answer('/transcript', transcript[0]);
}
const chatLog = () => container.querySelector<HTMLElement>('#chat-log')!;
const terminal = () => container.querySelector<HTMLElement>('#terminal-output')!;
const drawn = () => chatLog().querySelectorAll('.chat-item').length;
/** `paneId` opened afresh with its terminal chosen (the toggle's choice, in memory). */
function openOnTerminal(paneId: string): void {
  open(paneId);
  view.setMode('terminal', true);
  view.destroy();
  reqs.length = 0;
  open(paneId);
}

beforeEach(() => {
  reqs = holdBridge();
  localStorage.clear();
  clearToasts();
  setAppState(structuredClone(state)); // p1: claude working; p6: claude blocked
  store.wsConnected = true;
  container = document.body.appendChild(document.createElement('div'));
});
afterEach(() => {
  view.destroy();
  container.remove();
  store.view.deskMode = false;
  vi.useRealTimers();
});

describe('pane view: chat', () => {
  it('opens a Claude pane on its chat, reading its transcript before any screen', async () => {
    open('p1');
    assert.deepEqual(
      [store.view.paneViewMode, terminal().style.display, sent(reqs)],
      ['chat', 'none', ['GET /api/panes/p1/transcript']],
    );
    await answer('/transcript', transcript[0]);
    assert.deepEqual([calls.toggle, chatLog().style.display, drawn()], [[true], '', 2]);
  });

  it('appends its own items to those drawn', async () => {
    await openChat();
    const first = chatLog().firstElementChild;
    items('p2', [said('not ours')], 400);
    items('p1', [said('and more')], 300);
    assert.deepEqual([drawn(), chatLog().firstElementChild === first], [3, true]);
  });

  it('draws a new session afresh', async () => {
    await openChat();
    const first = chatLog().firstElementChild;
    items('p1', [said('and more')], 10, true, 'new-session');
    assert.equal(drawn(), 1);
    assert.match(chatLog().textContent!, /and more/);
    assert.ok(chatLog().firstElementChild !== first, 'no node, nor an open <details>, carries over');
  });

  it.each([
    [false, true],
    [true, false],
  ])('a tap on a link, text selected: %s, opens it: %s', async (selected, opens) => {
    await openChat();
    items('p1', [said('PR: https://example.com/pull/1')], 300);
    const sel = getSelection()!;
    sel.removeAllRanges();
    if (selected) sel.selectAllChildren(chatLog().lastElementChild!);
    let through = false;
    const record = (e: Event) => {
      through = !e.defaultPrevented;
      e.preventDefault();
    }; // the test itself never follows a link
    document.addEventListener('click', record);
    chatLog()
      .querySelector('a.chat-link')!
      .dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    document.removeEventListener('click', record);
    assert.equal(through, opens);
    assert.equal(sel.isCollapsed, true, 'a tap that ends a selection opens nothing');
  });

  it('runs at most one availability probe at a time', async () => {
    vi.useFakeTimers();
    openOnTerminal('p3');
    await answer('/read?source=visible', read[1]);
    assert.equal(count('/transcript'), 1);
    await vi.advanceTimersByTimeAsync(3000 * 3); // the refresh timer re-probes a claude pane without chat
    assert.equal(count('/transcript'), 1, 'no second probe while the first is in flight');
    await answer('/transcript', { available: false });
    await vi.advanceTimersByTimeAsync(3000);
    assert.equal(count('/transcript'), 2, 'the next tick probes again once it is answered');
  });

  it('does nothing after destroy()', async () => {
    open('p1');
    view.destroy();
    assert.equal(wsListeners.size, 0, 'off the socket');
    await answer('/transcript', transcript[0]);
    assert.deepEqual([calls.toggle, chatLog().innerHTML], [[], '']);
    store.view.paneViewMode = 'chat';
    view.setMode('terminal', true); // an answer landing after the pane was left
    assert.equal(store.view.paneViewMode, 'chat', "the next pane's mode untouched");
    reqs.length = 0;
    open('p1');
    assert.deepEqual(
      reqs.map((q) => q.url),
      ['/api/panes/p1/transcript'],
      'no terminal choice kept',
    );
  });

  it("keeps the toggle's choice as that pane's own, in memory only", async () => {
    openOnTerminal('p4');
    assert.ok(reqs[0].url.startsWith('/api/panes/p4/read?source=visible'), 'its terminal first');
    await answer('/api/panes/p4/read?source=visible', read[1]);
    await answer('/api/panes/p4/transcript', transcript[0]);
    assert.equal(store.view.paneViewMode, 'terminal', 'a transcript found leaves it there');
    assert.equal(localStorage.getItem('herdr_pane_view'), null);
    view.setMode('chat', true);
    view.destroy();
    open('p4');
    assert.equal(store.view.paneViewMode, 'chat', 'toggled back: its chat again');
  });

  it("leaves other panes on their chat when one's terminal is chosen", () => {
    openOnTerminal('p4');
    view.destroy();
    open('p1');
    assert.equal(store.view.paneViewMode, 'chat');
  });

  it('opened on its chat with the socket down, a fallback poll with a transcript shows the toggle', async () => {
    vi.useFakeTimers();
    store.wsConnected = false;
    open('p1');
    await answer('/transcript', { error: 'down' }, 500); // the first GET fails
    assert.deepEqual(calls.toggle, []);
    await vi.advanceTimersByTimeAsync(3000);
    await answer('/transcript', { ...transcript[0], reset: true });
    assert.deepEqual(calls.toggle, [true]);
  });
});

describe('pane view: suspended (a Desk under a drawer)', () => {
  it('takes no items and reads nothing, with the socket down too', async () => {
    vi.useFakeTimers();
    await openChat();
    view.suspend();
    items('p1', [said('late')], 999);
    await vi.advanceTimersByTimeAsync(3000 * 2);
    store.wsConnected = false;
    await vi.advanceTimersByTimeAsync(3000 * 2);
    assert.ok(!/late/.test(chatLog().textContent!));
    assert.equal(reqs.filter((q) => !q.answered).length, 0);
  });

  it('resumed, goes on as it was', async () => {
    await openChat();
    const first = chatLog().firstElementChild;
    view.suspend();
    store.view.paneViewMode = 'terminal'; // the drawer's
    calls.toggle = [];
    view.resume();
    assert.deepEqual([store.view.paneViewMode, calls.toggle], ['chat', [true]]);
    items('p1', transcript[0].items!, transcript[0].cursor!, true); // the re-sent watch's tail, as shown
    assert.ok(chatLog().firstElementChild === first, 'not redrawn');
    items('p1', [said('after')], 999);
    assert.match(chatLog().textContent!, /after/);
  });

  it('reports nothing of a probe failing meanwhile', async () => {
    vi.useFakeTimers();
    openOnTerminal('p3'); // the terminal first, then the probe
    await answer('/api/panes/p3/read?source=visible', read[1]);
    const modes = calls.modes;
    view.suspend();
    await answer('/api/panes/p3/transcript', { error: 'boom' }, 500);
    assert.equal(calls.modes, modes);
  });

  it('reads a scrollback it dropped again with the next look at the terminal', async () => {
    openOnTerminal('p3'); // the terminal first, then its scrollback
    await answer('/api/panes/p3/read?source=visible', read[1]);
    view.setMode('chat', false);
    view.suspend();
    await answer('/api/panes/p3/read?source=recent', lines('old'));
    view.resume();
    view.setMode('terminal', false);
    await answer('/api/panes/p3/read?source=visible', read[1]);
    await answer('/api/panes/p3/read?source=recent', lines('new'));
    assert.match(container.querySelector('#term-history')!.textContent!, /new-0/);
    assert.ok(!/old-0/.test(container.querySelector('#term-history')!.textContent!));
  });

  it('resumed on its terminal, reads what scrolled into its history meanwhile', async () => {
    openOnTerminal('p3');
    await answer('/api/panes/p3/read?source=visible', read[1]);
    await answer('/api/panes/p3/read?source=recent', lines('new'));
    view.suspend();
    view.resume();
    while (waiting('/api/panes/p3/read?source=visible').length)
      await answer('/api/panes/p3/read?source=visible', read[1]);
    assert.equal(count('/api/panes/p3/read?source=recent'), 2);
  });

  it('makes a switch asked for meanwhile (a typing option landing under a drawer) as it resumes', async () => {
    await openChat();
    view.suspend();
    view.setMode('terminal', false);
    assert.equal(terminal().style.display, 'none', 'not under the drawer');
    view.resume();
    assert.deepEqual([store.view.paneViewMode, terminal().style.display], ['terminal', '']);
  });

  it("leaves the scrollback of a terminal look from before it to the resume's", async () => {
    await openChat();
    view.setMode('terminal', false); // its first terminal look: a screen read, then the scrollback
    view.suspend();
    view.resume(); // the resume's own look
    const screens = waiting('/api/panes/p1/read?source=visible');
    assert.equal(screens.length, 2);
    screens[0].answered = true;
    screens[0].answer(200, read[1]); // the old one lands first: held then, it draws nothing
    await flush();
    assert.equal(count('source=recent'), 0, 'no scrollback from the old look');
    await answer('/api/panes/p1/read?source=visible', read[1]);
    assert.equal(count('source=recent'), 1, "the resume's look reads it");
  });

  it('applies a fallback poll in flight neither then nor after the resume', async () => {
    vi.useFakeTimers();
    await openChat();
    store.wsConnected = false;
    await vi.advanceTimersByTimeAsync(3000); // the socket down: a fallback poll
    view.suspend();
    await answer('/transcript?session=', {
      available: true,
      sessionId: SESSION,
      cursor: 999,
      reset: false,
      items: [said('stale')],
    });
    view.resume();
    assert.ok(!/stale/.test(chatLog().textContent!));
  });
});

describe('pane view: the chat’s ↓', () => {
  // happy-dom lays nothing out: the log's box is `tall`, each item 100px over 1800px of the rest
  let reduced: boolean; // prefers-reduced-motion
  let grown: number; // what images that came in added
  let tall: number; // the log's box
  let resized: () => void; // its ResizeObserver's callback
  const more = (text: string): void => items('p1', [said(text)], 300);
  const tail = (list: TimelineItem[], cursor: number): void => items('p1', list, cursor, true);
  /** the user (or a smooth scroll) moves the log to `top`: the browser tells it with a scroll event */
  const scroll = (top: number): void => {
    chatLog().scrollTop = top;
    chatLog().dispatchEvent(new Event('scroll'));
  };
  async function opened(): Promise<HTMLElement> {
    open('p1');
    Object.defineProperty(chatLog(), 'scrollHeight', { configurable: true, get: () => 1800 + 100 * drawn() + grown });
    Object.defineProperty(chatLog(), 'clientHeight', { configurable: true, get: () => tall });
    await answer('/transcript', transcript[0]);
    chatLog().dispatchEvent(new Event('scroll')); // its jump to the end, as a browser tells it
    return chatLog();
  }
  beforeEach(() => {
    reduced = false;
    grown = 0;
    tall = 500;
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(fn: () => void) {
          resized = fn;
        }
        observe() {}
        disconnect() {}
      },
    );
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: q === '(prefers-reduced-motion: reduce)' && reduced }));
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('shows once the chat is more than 60px up from its newest item, told once', async () => {
    const log = await opened();
    assert.equal(log.scrollTop, 2000, 'opens on its newest item');
    scroll(1460);
    assert.deepEqual(calls.jump, []);
    scroll(1300);
    scroll(1200);
    assert.deepEqual(calls.jump, ['away']);
  });

  it('gets a dot for items that come while scrolled up, which stay where the user reads', async () => {
    const log = await opened();
    scroll(1200);
    more('one');
    more('two');
    assert.deepEqual([log.scrollTop, calls.jump], [1200, ['away', 'away+new']]);
  });

  it('goes once the chat is back at its end by hand, which follows appends again', async () => {
    const log = await opened();
    scroll(1200);
    more('one');
    scroll(1600);
    assert.deepEqual(calls.jump, ['away', 'away+new', 'end']);
    more('two');
    assert.equal(log.scrollTop, 2200);
  });

  it('gets a dot from a re-watch (a reconnect, a resume) only for an item not drawn yet', async () => {
    const log = await opened();
    scroll(300);
    tail(transcript[0].items!, 800); // past lines never drawn only
    tail([], 850); // a tail with nothing to show (a Desk's, its hidden tools filling it)
    assert.deepEqual(calls.jump, ['away']);
    tail([...transcript[0].items!, said('meanwhile')], 900);
    assert.deepEqual(calls.jump, ['away', 'away+new']);
    assert.equal(log.scrollTop, 300, 'the reader kept where they were');
  });

  it('leaves a chat at its end there through a re-watch', async () => {
    const log = await opened();
    more('one');
    tail(transcript[0].items!, 1000);
    assert.deepEqual([log.scrollTop, calls.jump], [log.scrollHeight, []]);
  });

  describe('tapped', () => {
    let to: ScrollToOptions[];
    async function away(): Promise<HTMLElement> {
      const log = await opened();
      to = [];
      log.scrollTo = ((o: ScrollToOptions) => {
        to.push(o);
      }) as typeof log.scrollTo;
      scroll(500);
      return log;
    }

    it('scrolls smoothly to the newest item and goes at once, its dot too', async () => {
      await away();
      more('one');
      view.toBottom();
      assert.deepEqual([to, calls.jump], [[{ top: 2100, behavior: 'smooth' }], ['away', 'away+new', 'end']]);
    });

    it('follows an append on the way down', async () => {
      const log = await away();
      view.toBottom();
      scroll(900);
      more('one');
      assert.deepEqual([log.scrollTop, calls.jump.at(-1)], [2100, 'end']);
    });

    it("gives the scroll back to the user's own scroll up on the way down", async () => {
      const log = await away();
      view.toBottom();
      scroll(1200);
      scroll(1100);
      assert.deepEqual(calls.jump.at(-1), 'away');
      more('one');
      assert.equal(log.scrollTop, 1100);
    });
  });

  it('with reduced motion, takes the chat to its end at once', async () => {
    reduced = true;
    const log = await opened();
    scroll(100);
    view.toBottom();
    assert.deepEqual([log.scrollTop, calls.jump], [2000, ['away', 'end']]);
  });

  it('is never there over the terminal, where a late tap does nothing', async () => {
    reduced = true;
    const log = await opened();
    scroll(100);
    view.setMode('terminal', false);
    assert.deepEqual(calls.jump, ['away', 'end']);
    view.toBottom();
    assert.equal(log.scrollTop, 100);
  });

  it.each([
    [true, 2250],
    [false, 1000],
  ])('as an image loads and the box shrinks, a chat at its end: %s stays at %i', async (atEnd, top) => {
    const log = await opened();
    items('p1', [{ kind: 'user', text: '', images: ['data:image/png;base64,AAAA'], sidechain: false, ts: null }], 300);
    assert.equal(log.scrollTop, 2100);
    scroll(atEnd ? 1600 : 1000); // its end, as a browser clamps it
    grown = 150;
    log.querySelector('img')!.dispatchEvent(new Event('load')); // which doesn't bubble: heard on its way down
    tall = 300;
    resized();
    assert.deepEqual([log.scrollTop, calls.jump], [top, atEnd ? [] : ['away']]);
  });

  describe('a card opened to be answered (its unpin, QuestionCard.tsx)', () => {
    async function unpinned(): Promise<{ log: HTMLElement; card: Element }> {
      const log = await opened();
      const card = log.querySelector('.chat-item')!;
      card.dispatchEvent(new Event('unpin')); // which doesn't bubble: heard on its way down
      scroll(1500); // opening scrolled it (to its end: a short chat)
      return { log, card };
    }

    it('holds the chat where it is, at its end too, as items come and the card grows', async () => {
      const { log, card } = await unpinned();
      assert.deepEqual(calls.jump, ['away']);
      more('one');
      grown = 200;
      card.dispatchEvent(new Event('load'));
      assert.equal(log.scrollTop, 1500);
    });

    it('holds it too as something in the chat is folded, its end still in sight', async () => {
      const { log } = await unpinned();
      log.querySelector('.chat-item')!.dispatchEvent(new Event('toggle'));
      more('one');
      assert.equal(log.scrollTop, 1500);
    });

    it.each([
      [
        "the user's own scroll to the end",
        (log: HTMLElement) => {
          log.dispatchEvent(new Event('touchmove'));
          scroll(1500);
        },
      ],
      ['the ↓', () => view.toBottom()],
    ])('lets go at %s', async (_, release) => {
      const { log } = await unpinned();
      release(log);
      more('one');
      assert.equal(log.scrollTop, 2100);
    });
  });

  it('unpins the chat as a tool result opens past its end, and is at its end once it closes', async () => {
    const log = await opened();
    items(
      'p1',
      [
        {
          kind: 'tool_result',
          forId: 'u1',
          text: 'a long result',
          truncated: false,
          isError: false,
          sidechain: false,
          ts: null,
        },
      ],
      300,
    );
    scroll(1600); // as a browser clamps it and tells it
    const toggle = (px: number) => {
      grown = px;
      log.querySelector('details')!.dispatchEvent(new Event('toggle'));
    }; // which doesn't bubble
    toggle(400);
    toggle(0);
    assert.deepEqual(calls.jump, ['away', 'end']);
    toggle(400);
    more('next');
    assert.equal(log.scrollTop, 1600, "what comes next doesn't move the reader");
    assert.deepEqual(calls.jump, ['away', 'end', 'away', 'away+new']);
  });

  it("unpins the chat as a long message's fold opens past its end, before anything else comes, and is at its end once it is folded again", async () => {
    const log = await opened();
    document.body.style.lineHeight = '20px';
    const spy = vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockReturnValue(800); // the message's: 40 lines
    onTestFinished(() => {
      document.body.style.lineHeight = '';
      spy.mockRestore();
    });
    items('p1', [user(`the log: ${'x '.repeat(900)}`)], 300);
    const summary = [...log.querySelectorAll<HTMLElement>('.chat-user')].at(-1)!.querySelector('summary')!;
    // (the browser's own toggle comes later, in a task of its own; happy-dom's before React has drawn the rest)
    // the log is as tall as what it draws
    Object.defineProperty(log, 'scrollHeight', {
      get: () => 1800 + 100 * drawn() + (summary.textContent === 'Show less' ? 700 : 0),
    });
    scroll(1600); // as a browser clamps it and tells it
    await fire(() => summary.click());
    await fire(() => summary.click());
    assert.deepEqual(calls.jump, ['away', 'end']);
    await fire(() => summary.click());
    more('next');
    assert.equal(log.scrollTop, 1600, "what comes next doesn't move the reader");
  });
});

describe('pane view: answer panel', () => {
  async function blocked(): Promise<void> {
    open('p6');
    await answer('/transcript', transcript[0]); // chat: the blocked pane's panel shows
    assert.deepEqual(calls.prompt, [{ parsed: null, id: '', screen: null }], 'empty until the screen is read');
    await answer(PROMPT, { ansi: ASK });
  }
  const shown = () => calls.prompt[calls.prompt.length - 1];
  const withStatus = (status: AgentStatus) => {
    const s = structuredClone(state);
    for (const ws of s.workspaces)
      for (const t of ws.tabs) for (const p of t.panes) if (p.paneId === 'p6') p.agent!.status = status;
    setAppState(s);
    view.onState();
  };

  it('feeds the prompt read off the screen, its identity and the screen', async () => {
    await blocked();
    const { parsed, id } = shown()!;
    assert.deepEqual(
      [parsed!.options.map((o) => o.label), parsed!.question, id],
      [['apple', 'banana', 'cherry'], 'Pick a fruit', promptIdentity(ASK)],
    );
    assert.match(shown()!.screen!, /banana/);
  });

  it('feeds a new prompt only once its identity changes', async () => {
    vi.useFakeTimers();
    await blocked();
    const first = shown()!;
    await vi.advanceTimersByTimeAsync(1200);
    await answer(PROMPT, { ansi: `${ASK}\n\u001b[2m status bar\u001b[0m` }); // the status bar below
    assert.ok(shown()!.parsed === first.parsed);
    assert.match(shown()!.screen!, /status bar/);
    await vi.advanceTimersByTimeAsync(1200);
    await answer(PROMPT, { ansi: ASK.replace('Pick a fruit', 'Pick another') });
    assert.deepEqual([shown()!.parsed!.question, shown()!.id !== first.id], ['Pick another', true]);
  });

  it('feeds none once the pane is no longer blocked', async () => {
    await blocked();
    withStatus('working');
    assert.equal(shown(), null);
  });

  async function answeredInDrawer(chat: boolean): Promise<void> {
    await blocked();
    store.view.paneBackRoute = '#/desk/personal';
    location.hash = '#/pane/p6';
    view.answered(shown()!.id, chat, Promise.resolve());
    await flush();
  }

  it('closes its drawer once a sent answer has the agent working', async () => {
    await answeredInDrawer(false);
    push({
      type: 'agent_status',
      paneId: 'p6',
      agent: 'claude',
      from: 'blocked',
      to: 'working',
      workspaceLabel: null,
      tabLabel: null,
    });
    assert.equal(location.hash, '#/desk/personal');
  });

  it('keeps its drawer after Chat about this', async () => {
    await answeredInDrawer(true);
    withStatus('working');
    assert.equal(location.hash, '#/pane/p6');
  });

  it.each([
    [true, ['Answer not confirmed']],
    [false, []],
  ])('a press that went out: %s, with the pane still blocked 10 s on, toasts %j', async (sent, toasts) => {
    vi.useFakeTimers();
    await blocked();
    view.answered(shown()!.id, false, sent ? Promise.resolve() : Promise.reject(new Error('boom')));
    await vi.advanceTimersByTimeAsync(9_999);
    assert.deepEqual(getToasts(), []);
    await vi.advanceTimersByTimeAsync(1);
    assert.deepEqual(
      getToasts().map((t) => t.title),
      toasts,
    );
  });

  it.each([
    [true, 'Pick another'],
    [false, 'Pick a fruit'],
  ])('after a 409, a re-read still current: %s, shows %s', async (current, question) => {
    await blocked();
    const done = view.reread(() => current);
    await answer(PROMPT, { ansi: ASK.replace('Pick a fruit', 'Pick another') });
    await done;
    assert.equal(shown()!.parsed!.question, question);
  });
});

describe("pane view: a Desk's suggestions, tapped", () => {
  const post = (topic: string): TimelineItem => said(`<!-- topic ${topic} -->\n${topic}?\n\n<!-- suggest\nok\n-->`);
  const sending = (...outbox: string[]): void => {
    const s = structuredClone(state);
    const entry = (text: string) => ({ id: text, text, state: 'queued' as const, images: 0, at: 0 });
    s.orchestrators.find((o) => o.name === 'personal')!.headless.outbox = outbox.map(entry);
    setAppState(s);
    view.onState();
  };
  let went: string[];
  const chip = (topic: string) => `[data-topic-run="${topic}"] [data-action="suggestion-send"]`;
  const tap = (topic: string) => fire(() => chatLog().querySelector<HTMLElement>(chip(topic))!.click());
  beforeEach(async () => {
    vi.useFakeTimers();
    store.view.deskMode = true;
    went = [];
    open('hl:personal', { answer: async (text) => !!went.push(text) });
    Object.defineProperty(chatLog(), 'scrollHeight', { configurable: true, get: () => 1800 + 100 * drawn() });
    Object.defineProperty(chatLog(), 'clientHeight', { configurable: true, get: () => 500 });
    await answer('/transcript', { ...transcript[0], items: [post('a'), post('b')] });
    vi.advanceTimersByTime(400);
  });

  it('sends nothing in the 0.4 s after a new post moved the chat, then does', async () => {
    items('hl:personal', [post('c')], 300);
    vi.advanceTimersByTime(399);
    await tap('b');
    assert.deepEqual(went, []);
    vi.advanceTimersByTime(1);
    await tap('b');
    assert.deepEqual(went, ['> Replying to your message: b?\n\n> Reading: b\n\nok']);
  });

  it("follows its end after a message of the composer's sent with a card open, a fold toggled there too", () => {
    const item = chatLog().querySelector('.chat-item')!;
    item.dispatchEvent(new Event('unpin'));
    sending('typed');
    item.dispatchEvent(new Event('toggle'));
    items('hl:personal', [post('c')], 300);
    assert.equal(chatLog().scrollTop, chatLog().scrollHeight);
  });

  it('sends nothing at the second tap of a double one on a fold, which moved the chat under it', async () => {
    const long = Array.from({ length: 9 }, (_, i) => `Line ${i} of c.`).join('\n\n');
    items('hl:personal', [said(`<!-- topic c -->\n${long}`)], 300);
    vi.advanceTimersByTime(400);
    await fire(() => chatLog().querySelector<HTMLElement>('[data-fold] > summary')!.click());
    await tap('b');
    assert.deepEqual(went, []);
    vi.advanceTimersByTime(400);
    await tap('b');
    assert.equal(went.length, 1);
  });

  it('leaves a chat scrolled up where it is, one after another; a message of the composer’s brings it to its end', async () => {
    chatLog().dispatchEvent(new Event('scroll'));
    chatLog().scrollTop = 300;
    chatLog().dispatchEvent(new Event('scroll'));
    await tap('a');
    await tap('b');
    sending(went[0]);
    sending(...went);
    items('hl:personal', [post('c')], 300);
    await tap('c');
    assert.equal(went.length, 2, 'a new post may have moved what is on show here too');
    vi.advanceTimersByTime(400);
    await tap('c');
    sending(...went);
    assert.deepEqual([went.length, chatLog().scrollTop], [3, 300]);
    sending(...went, 'typed');
    assert.equal(chatLog().scrollTop, chatLog().scrollHeight);
  });
});

describe("pane view: a Desk's outbox", () => {
  it("draws its State's messages not in its transcript yet after its items, as the State changes", async () => {
    const WAITING = 'Waiting — the Desk reads it after its current step';
    const sending = (outbox: { id: string; text: string; state: 'queued' | 'taken' | 'undelivered' }[]): void => {
      const s = structuredClone(state);
      s.orchestrators.find((o) => o.name === 'personal')!.headless.outbox = outbox.map((o) => ({
        ...o,
        images: 0,
        at: 0,
      }));
      setAppState(s);
    };
    const shown = (): string[] =>
      [...chatLog().querySelectorAll<HTMLElement>('[data-outbox]')].map(
        (e) =>
          `${e.querySelector('.chat-user')!.textContent} ${e.dataset.outbox}: ${e.querySelector('[data-note]')?.textContent}`,
      );
    store.view.deskMode = true;
    sending([{ id: 'b', text: 'second', state: 'queued' }]);
    open('hl:personal');
    assert.deepEqual(shown(), [`second queued: ${WAITING}`], 'before its transcript is read');
    await answer('/transcript', { ...transcript[0], items: [said('Ready.')] });
    assert.deepEqual(shown(), [`second queued: ${WAITING}`], 'after the chat read in');
    sending([
      { id: 'b', text: 'second', state: 'queued' },
      { id: 'c', text: 'third', state: 'queued' },
    ]);
    view.onState();
    assert.deepEqual(shown(), [`second queued: ${WAITING}`, `third queued: ${WAITING}`]);
    sending([{ id: 'c', text: 'third', state: 'undelivered' }]);
    view.onState();
    assert.deepEqual(shown(), ['third undelivered: Not sent']);
  });
});

describe("pane view: a Desk's orchestrator at work", () => {
  let stops: number;
  const at = (status: 'working' | 'blocked' | 'done' | 'idle' | 'stopped', compacting = false, queued = true): void => {
    const s = structuredClone(state);
    const h = s.orchestrators.find((o) => o.name === 'personal')!.headless;
    h.status = status;
    h.compact = compacting ? { state: 'running', from: 64, to: null, error: '' } : null;
    h.outbox = queued ? [{ id: 'q', text: 'and then?', images: 0, at: 0, state: 'queued' }] : [];
    setAppState(s);
    view.onState();
  };
  const bubble = () => chatLog().querySelector<HTMLElement>('[data-typing]');
  const stop = () => bubble()!.querySelector<HTMLElement>('#btn-desk-interrupt[aria-label="Interrupt"]');
  // its words, then ■ where it has its button (drawn: no glyph)
  const shown = (): string => bubble()!.textContent + (stop()?.querySelector('svg') ? '■' : '');
  const turn = (list: TimelineItem[], cursor: number, reset = false): void => items('hl:personal', list, cursor, reset);
  const tool: TimelineItem = {
    kind: 'tool_use',
    id: 't1',
    name: 'agent_read',
    summary: 'wc-shell',
    todos: null,
    ask: null,
    sidechain: false,
    ts: null,
  };
  async function working(list: TimelineItem[] = [user('look at it')]): Promise<void> {
    store.view.deskMode = true;
    stops = 0;
    open('hl:personal', { interrupt: () => stops++ });
    at('working');
    await answer('/transcript', { ...transcript[0], items: list });
  }

  it.each([
    ['thinking… before it says anything', () => {}, 'thinking…■'],
    ['the hidden tool call it runs', () => turn([tool], 301), 'agent_read wc-shell■'],
    [
      'thinking… again once it has spoken',
      () => {
        turn([tool], 301);
        turn([said('It is fine.')], 302);
      },
      'thinking…■',
    ],
    ['compacting… while it compacts', () => at('working', true), 'compacting…■'],
    ["its tool call through a reconnect's re-watch", () => turn([tool], 10, true), 'agent_read wc-shell■'],
  ])('its bubble says %s', async (_, step, words) => {
    await working();
    step();
    assert.equal(shown(), words);
  });

  it('draws its bubble last, after the message queued behind its turn, its ■ interrupting', async () => {
    await working();
    assert.ok(chatLog().lastElementChild === bubble());
    assert.ok(bubble()!.previousElementSibling!.matches('[data-outbox="queued"]'));
    stop()!.click();
    assert.equal(stops, 1);
  });

  it.each(['blocked', 'done', 'idle', 'stopped'] as const)('draws no bubble once it is %s', async (status) => {
    await working();
    at(status);
    assert.ok(bubble() === null);
  });

  it('draws its bubble, not "No messages yet.", for a tail of hidden tool calls only', async () => {
    await working();
    at('working', false, false);
    turn([tool], 20, true); // a reconnect mid-turn
    assert.ok(!!bubble() && chatLog().querySelector('.chat-empty') === null);
  });

  it('says nothing of a message that only left the outbox', async () => {
    await working([tool]);
    at('idle', false, false);
    assert.equal(chatLog().textContent, 'No messages yet.');
  });
});

describe("pane view: how far a Desk's chat is read", () => {
  // the layout happy-dom has none of: the log 500px tall from y 100, its items one under the other, 100px each (a tall one 700px)
  const all = (): HTMLElement[] => [...chatLog().querySelectorAll<HTMLElement>('.chat-item')];
  const height = (list: Element[]): number => list.reduce((y, e) => y + (/tall/.test(e.textContent!) ? 700 : 100), 0);
  const line = (): Element | null => chatLog().querySelector('[data-read-line]');
  const under = (): number =>
    all().findIndex((e) => line()!.compareDocumentPosition(e) & Node.DOCUMENT_POSITION_FOLLOWING);
  /** the words of the item under the line; null: no line */
  const over = (): string | null => line() && all()[under()].textContent;
  const rect = (e: Element): DOMRect => {
    if (e === chatLog()) return new DOMRect(0, 100, 300, 500);
    const at = e === line() ? under() : all().indexOf(e as HTMLElement);
    return new DOMRect(0, 100 - chatLog().scrollTop + height(all().slice(0, at)), 300, e === line() ? 0 : height([e]));
  };
  let sheet: Element | null; // what covers the chat
  let above: number[];
  let answered: string[]; // the suggestions sent
  let hidden: boolean;
  let t = 1795478400000;
  /** a reply of posts `from` to `to` (one time), the `after`th message */
  const reply = (from: number, to: number, after = 0): TimelineItem =>
    said(Array.from({ length: to - from + 1 }, (_, i) => `p${from + i}`).join('\n\n---\n\n'), t + after);
  const personal = (edit: (o: OrchestratorView) => void): void => {
    const s = structuredClone(store.appState!);
    edit(s.orchestrators.find((o) => o.name === 'personal')!);
    setAppState(s);
    view.onState();
  };
  const readTo = (n: number, after = 0) => personal((o) => (o.activity.read = { at: t + after, n }));
  const send = (text = 'typed'): void =>
    personal((o) => (o.headless.outbox = [{ id: text, text, state: 'queued', images: 0, at: t }]));
  const come = (...list: TimelineItem[]): void => items('hl:personal', list, 300);
  /** the marks sent to the bridge */
  const marks = () => reqs.flatMap((r) => (r.url.endsWith('/personal/activity/seen') ? [r.body.read] : []));
  /** two seconds with the chat as it is */
  const look = (): void => {
    chatLog().dispatchEvent(new Event('scroll'));
    vi.advanceTimersByTime(2000);
  };
  const scroll = (top: number): void => {
    chatLog().dispatchEvent(new Event('touchmove'));
    chatLog().scrollTop = top;
    look();
  };
  /** opened on `list`, read up to post `n` of the first reply (undefined: never looked at) */
  async function opened(n: number | undefined, ...list: TimelineItem[]): Promise<void> {
    store.view.deskMode = true;
    open('hl:personal', { above: (k) => above.push(k), answer: async (text) => !!answered.push(text) });
    if (n) readTo(n);
    let top = 0;
    Object.defineProperties(chatLog(), {
      scrollHeight: { get: () => height(all()) },
      clientHeight: { get: () => 500 },
      scrollTop: { get: () => top, set: (y) => (top = Math.max(0, Math.min(y, height(all()) - 500))) },
    });
    await answer('/transcript', { ...transcript[0], items: list });
  }
  beforeEach(() => {
    vi.useFakeTimers();
    t += 1000; // posts of its own: those read are kept for the app's life
    [sheet, above, answered, hidden] = [null, [], [], false];
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', false); // the engine draws at once (flushSync), by timers too
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      return rect(this);
    });
    vi.spyOn(document, 'elementFromPoint').mockImplementation(
      (_, y) => sheet ?? all().find((e) => rect(e).top <= y && y < rect(e).bottom) ?? null,
    );
    vi.spyOn(document, 'hidden', 'get').mockImplementation(() => hidden);
    vi.spyOn(document, 'hasFocus').mockReturnValue(true);
  });
  afterEach(() => {
    setTopic('personal', null);
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('takes all there is as read the first time, at its end with no line; what comes later is not', async () => {
    await opened(undefined, reply(1, 10));
    assert.deepEqual([marks(), over(), chatLog().scrollTop], [[{ at: t, n: 10 }], null, 500]);
    hidden = true;
    come(reply(11, 12, 1));
    assert.equal(over(), 'p11');
  });

  it('takes nothing as read on a new Desk, whose first reply may come with the user elsewhere', async () => {
    await opened(undefined);
    assert.deepEqual(marks(), [{ at: 1, n: 1 }]);
  });

  it('opens at the line, over the first post unread, and at its end with none', async () => {
    await opened(2, reply(1, 10));
    assert.deepEqual([over(), chatLog().scrollTop], ['p3', 200 - 96]);
    readTo(10);
    items('hl:personal', [user('hi', undefined, t), reply(1, 10)], 400, true, 'another session');
    assert.deepEqual([over(), chatLog().scrollTop], [null, 600]);
  });

  it('counts the posts whose end stayed in sight a second, up to the first that did not; the line stays under the eyes', async () => {
    await opened(2, reply(1, 20));
    chatLog().dispatchEvent(new Event('scroll'));
    vi.advanceTimersByTime(1000);
    assert.deepEqual(marks(), []);
    look();
    assert.deepEqual([marks(), over(), above], [[{ at: t, n: 6 }], 'p3', []]);
    scroll(1500); // past p7 to p15
    assert.deepEqual([marks().at(-1).n, over(), above], [6, 'p7', [14, 9]]);
    scroll(600);
    scroll(1000);
    assert.deepEqual([marks().at(-1), above, over()], [{ at: t, n: 20 }, [14, 9, 0], null]);
  });

  it('counts nothing a send brought in sight until the user scrolls, a choice tapped there neither', async () => {
    await opened(2, reply(1, 10));
    look();
    send();
    look();
    chatLog().dispatchEvent(new Event('pointerdown'));
    send('a choice');
    look();
    assert.deepEqual([marks(), over(), chatLog().scrollTop], [[{ at: t, n: 6 }], 'p7', 600]);
    scroll(590);
    assert.deepEqual(marks().at(-1), { at: t, n: 10 });
  });

  it('nor what a question answered uncovers', async () => {
    await opened(2, reply(1, 10));
    const { pending } = messages.flatMap((m) =>
      m.type === 'state' ? m.state.orchestrators.flatMap((o) => (o.headless.pending ? o.headless : [])) : [],
    )[0];
    personal((o) => (o.headless.pending = pending));
    view.suspend();
    personal((o) => (o.headless.pending = null));
    view.resume();
    look();
    assert.deepEqual(marks(), []);
    chatLog().scrollTop = 110; // by a key or the scrollbar: no wheel, no finger
    look();
    assert.deepEqual(marks(), [{ at: t, n: 6 }]);
  });

  it('nor a suggestion tapped alone; one tapped as ↑ N new moved the chat under it is not sent', async () => {
    const p3 = said('p1\n\n---\n\np2\n\n---\n\n<!-- topic x: p3 -->\np3\n\n<!-- suggest\nyes\n-->', t);
    await opened(2, p3, reply(4, 10, 1));
    const tap = async () => {
      chatLog().querySelector<HTMLElement>('[data-action=suggestion-send]')!.click();
      await flush();
    };
    vi.advanceTimersByTime(900);
    await tap();
    personal(
      (o) => (o.headless.outbox = answered.map((text) => ({ id: text, text, state: 'queued', images: 0, at: t }))),
    );
    look();
    assert.deepEqual([answered.length, marks()], [1, []]);
    send();
    personal((o) => (o.headless.outbox = []));
    vi.advanceTimersByTime(3000);
    view.toLine();
    await tap();
    assert.equal(answered.length, 1);
  });

  it('counts a short reply that comes under the eyes after a send, not the posts it left behind', async () => {
    await opened(2, reply(1, 20));
    send();
    look();
    come(reply(21, 22, 1));
    look();
    assert.deepEqual([marks(), above.at(-1)], [[], 18]);
  });

  it('counts nothing at a finger moved across it, which pulls out a drawer, only at one moved up or down', async () => {
    await opened(4, reply(1, 8));
    send();
    const finger = (x: number, y: number): void => {
      for (const [type, clientX, clientY] of [
        ['touchstart', 100, 300],
        ['touchmove', x, y],
      ] as const)
        chatLog().dispatchEvent(new TouchEvent(type, { touches: [{ clientX, clientY } as Touch] }));
      look();
    };
    finger(250, 310);
    assert.deepEqual(marks(), []);
    finger(110, 250);
    assert.equal(marks().length, 1);
  });

  it('stays at its end as the link comes back, if posts were unread over it; left there, it goes to the line', async () => {
    await opened(2, reply(1, 20));
    send();
    items('hl:personal', [reply(1, 20), user('typed', undefined, t + 1)], 400, true);
    look();
    assert.deepEqual([chatLog().scrollTop, marks()], [height(all()) - 500, []]);
    hidden = true;
    document.dispatchEvent(new Event('visibilitychange'));
    assert.equal(chatLog().scrollTop, 104);
  });

  it('counts nothing covered, nor while the user is away', async () => {
    await opened(2, reply(1, 10));
    sheet = document.body;
    look();
    [sheet, hidden] = [null, true];
    look();
    assert.deepEqual(marks(), []);
    hidden = false;
    vi.advanceTimersByTime(1000);
    for (hidden of [true, false]) document.dispatchEvent(new Event('visibilitychange')); // a phone's timers stand still meanwhile
    vi.advanceTimersByTime(1000);
    assert.deepEqual(marks(), []);
    look();
    assert.deepEqual(marks(), [{ at: t, n: 6 }]);
  });

  it('a short reply under the eyes is read with no line; one longer than the screen is not, but by a scroll', async () => {
    await opened(6, reply(1, 6));
    come(reply(7, 8, 1));
    look();
    assert.deepEqual([marks(), over()], [[{ at: t + 1, n: 2 }], null]);
    come(reply(9, 15, 2));
    look();
    assert.deepEqual([marks().at(-1), over(), above.at(-1)], [{ at: t + 1, n: 2 }, 'p9', 7]);
    view.toLine();
    look();
    assert.deepEqual([chatLog().scrollTop, marks().at(-1)], [704, { at: t + 2, n: 4 }]);
  });

  it('waits at the line for what came while the user was away, and places it anew as they leave', async () => {
    await opened(2, reply(1, 4));
    look();
    assert.equal(over(), 'p3');
    hidden = true;
    document.dispatchEvent(new Event('visibilitychange'));
    assert.equal(over(), null);
    come(reply(5, 12, 1));
    assert.deepEqual([over(), chatLog().scrollTop], ['p5', 304]);
  });

  it("follows another device's reading, out of sight only", async () => {
    await opened(2, reply(1, 10));
    readTo(9);
    vi.advanceTimersByTime(1000);
    assert.equal(over(), 'p3');
    scroll(500);
    assert.equal(over(), null);
    come(reply(11, 20, 1));
    scroll(1500); // p11 to p15 skipped
    readTo(5, 1); // there
    vi.advanceTimersByTime(1000);
    assert.deepEqual(marks().at(-1), { at: t + 1, n: 10 });
    readTo(10, 1);
    for (const i of [2, 3]) come(reply(1, 4, i)); // the first over the top before a second went by: no line yet
    assert.equal(above.at(-1), 8);
    readTo(4, 3);
    vi.advanceTimersByTime(1000);
    assert.equal(above.at(-1), 0);
  });

  it('follows new posts from its line on where all of it is on the screen', async () => {
    await opened(undefined);
    hidden = true;
    come(reply(1, 3));
    hidden = false;
    come(reply(4, 10, 1));
    assert.deepEqual([over(), chatLog().scrollTop], ['p1', 500]);
  });

  it('marks all of it as read at once', async () => {
    await opened(2, reply(1, 20));
    send();
    assert.equal(above.at(-1), 18);
    view.toLine(true);
    assert.deepEqual([marks().at(-1), over(), above.at(-1)], [{ at: t, n: 20 }, null, 0]);
  });

  describe('read on on another device, where this one shows an older line', () => {
    const place = () => [over(), chatLog().scrollTop];
    const at = (n: number) => [`p${n}`, (n - 1) * 100 - 96];
    const back = (): void => {
      for (hidden of [true, false]) document.dispatchEvent(new Event('visibilitychange'));
    };

    it('goes to its line at once while the user is away, and to its end with all of it read', async () => {
      await opened(2, reply(1, 20));
      hidden = true;
      readTo(8);
      assert.deepEqual(place(), at(9));
      readTo(20);
      assert.deepEqual(place(), [null, 1500]);
    });

    it('goes there once untouched for a while, and reads nothing it shows so until the user is back', async () => {
      await opened(2, reply(1, 20));
      look();
      vi.advanceTimersByTime(10_000);
      readTo(8);
      assert.deepEqual(place(), at(9));
      const was = marks().length;
      look();
      assert.equal(marks().length, was);
      dispatchEvent(new Event('keydown'));
      look();
      assert.deepEqual(marks().at(-1), { at: t, n: 12 });
    });

    it('nor what the link, back again, then brings', async () => {
      await opened(2, reply(1, 10));
      look();
      vi.advanceTimersByTime(10_000);
      const was = marks().length;
      store.wsOpens++;
      readTo(10);
      items('hl:personal', [reply(1, 10), reply(11, 14, 1)], 400, true);
      vi.advanceTimersByTime(5000);
      assert.deepEqual([over(), marks().length], ['p11', was]);
    });

    it('goes to what it never had: it came and was read there with the link down here, the user up in the history', async () => {
      await opened(10, reply(1, 10));
      look();
      scroll(100);
      back();
      readTo(2, 1);
      items('hl:personal', [reply(1, 10), reply(11, 14, 1)], 400, true);
      assert.deepEqual(place(), ['p13', 900]);
      look();
      scroll(100);
      back(); // the link back alone moves nothing
      store.wsOpens++;
      look();
      assert.deepEqual(place(), [null, 100]);
    });

    it('never moves in use, nor for what only just came: a screen left open reads that by itself', async () => {
      await opened(2, reply(1, 20));
      vi.advanceTimersByTime(10_000);
      dispatchEvent(new Event('keydown'));
      readTo(8);
      vi.advanceTimersByTime(60_000);
      assert.deepEqual(place(), at(3));
      readTo(20);
      look();
      scroll(300);
      back();
      vi.advanceTimersByTime(60_000);
      const now = Date.now() - t;
      come(reply(21, 22, now));
      vi.advanceTimersByTime(1000);
      readTo(2, now);
      vi.advanceTimersByTime(1000);
      assert.deepEqual(place(), [null, 300]);
    });

    it('goes there as the user is back on the page and the link tells, but not under a finger', async () => {
      await opened(2, reply(1, 20));
      back();
      readTo(8);
      assert.deepEqual(place(), at(9));
      back();
      dispatchEvent(new Event('pointerdown'));
      readTo(10);
      look();
      assert.deepEqual(place(), at(9));
    });

    it('goes there though this one read on by itself before its link was back, not where it was read on the link', async () => {
      await opened(2, reply(1, 20));
      back();
      look();
      assert.deepEqual(marks().at(-1), { at: t, n: 6 });
      readTo(8); // read there before, told now that this one's reads join the two
      assert.deepEqual(place(), at(3));
      back();
      look();
      store.wsOpens++;
      look(); // the socket open, its State on the way
      readTo(20);
      assert.deepEqual(place(), [null, 1500]);
    });

    it('goes there over posts passed by here, those after them read here already', async () => {
      await opened(2, reply(1, 20));
      scroll(1500);
      look();
      scroll(1200);
      assert.deepEqual([over(), marks().length], ['p3', 0]);
      hidden = true;
      readTo(20);
      assert.deepEqual(place(), [null, 1500]);
      readTo(20);
      hidden = false;
      come(reply(21, 40, 1));
      view.toLine();
      look();
      scroll(1700);
      hidden = true;
      readTo(marks().at(-1)!.n, 1); // its own, told back
      assert.equal(chatLog().scrollTop, 1700);
    });

    it('tells again what was read with the link down though it came back under a drawer', async () => {
      await opened(2, reply(1, 10));
      look();
      view.suspend();
      store.wsOpens++;
      look();
      assert.equal(marks().length, 1);
      view.resume();
      assert.equal(marks().length, 2);
    });

    it('stays where the user, just back, reads: what comes then says nothing of where they were', async () => {
      await opened(10, reply(1, 10));
      look();
      vi.advanceTimersByTime(60_000);
      scroll(100);
      back();
      vi.advanceTimersByTime(4000);
      const now = Date.now() - t;
      come(reply(11, 12, now));
      readTo(2, now);
      look();
      assert.deepEqual(place(), [null, 100]);
    });

    it("stays in a PC's window without the focus while it is scrolled", async () => {
      const focus = vi.spyOn(document, 'hasFocus').mockReturnValue(false);
      onTestFinished(() => focus.mockRestore());
      vi.stubGlobal('matchMedia', (q: string) => ({ matches: !q.includes('reduced-motion') })); // a PC
      await opened(2, reply(1, 20));
      vi.advanceTimersByTime(11_000);
      chatLog().dispatchEvent(new Event('wheel', { bubbles: true }));
      readTo(8);
      assert.deepEqual(place(), at(3));
      vi.advanceTimersByTime(11_000);
      assert.deepEqual(place(), at(9));
    });

    it('goes there later where it could not at once: the page left, or untouched for minutes', async () => {
      await opened(2, reply(1, 20));
      readTo(8);
      look();
      assert.deepEqual(place(), at(3));
      back();
      assert.deepEqual(place(), at(9));
      dispatchEvent(new Event('keydown'));
      readTo(14);
      dispatchEvent(new Event('keydown')); // a draft typed on
      vi.advanceTimersByTime(100_000);
      assert.deepEqual(place(), at(9));
      vi.advanceTimersByTime(22_000);
      assert.deepEqual(place(), at(15));
      dispatchEvent(new Event('keydown'));
      readTo(16);
      chatLog().dispatchEvent(new Event('wheel')); // gone on with here: the place is the user's
      back();
      assert.deepEqual(place(), ['p17', at(15)[1]]);
    });
  });

  it('takes the line of what was read here away once the window is left a while, one in front only after minutes', async () => {
    await opened(2, reply(1, 6));
    look();
    vi.advanceTimersByTime(60_000);
    assert.equal(over(), 'p3');
    vi.advanceTimersByTime(60_000);
    assert.equal(over(), null);
    come(reply(7, 20, 1));
    view.toLine();
    dispatchEvent(new Event('keydown'));
    look();
    assert.equal(over(), 'p7');
    hidden = true;
    vi.advanceTimersByTime(11_000);
    assert.equal(over(), 'p11');
  });

  it('tells the bridge again what was read here while the link was down', async () => {
    await opened(2, reply(1, 10));
    look();
    assert.deepEqual(marks(), [{ at: t, n: 6 }]);
    store.wsOpens++;
    readTo(2); // its first State
    assert.deepEqual(marks(), [
      { at: t, n: 6 },
      { at: t, n: 6 },
    ]);
  });

  it("filtered to a topic, reads that topic's posts alone, the line over the first of them unread", async () => {
    const of = (topic: string, i: number) => said(`<!-- topic ${topic}: ${topic}${i} -->`, t + i);
    await opened(undefined, of('a', 0));
    come(...[1, 2, 3, 4, 5, 6, 7, 8].map((i) => of(i % 2 ? 'b' : 'a', i)));
    readTo(1);
    const was = marks().length;
    setTopic('personal', 'a');
    await flush();
    look();
    assert.deepEqual([marks().length, over()], [was, 'a2']);
    view.toLine(true); // its ✕
    setTopic('personal', null);
    await flush();
    look(); // at the chat's end again: not the user's move
    assert.deepEqual([marks().length, over(), above.at(-1)], [was, 'b1', 4]);
  });
});
