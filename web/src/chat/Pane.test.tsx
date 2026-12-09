// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, it, vi } from 'vitest';
import assert from 'node:assert/strict';
import { act, useState } from 'react';
import { draftKey, setDraft, setQuote } from '../shared/drafts.ts';
import { clearToasts, getToasts } from '../shared/notify.ts';
import { setAppState, store } from '../shared/store.ts';
import type { AppState, WsMessage } from '../types.ts';
import { orchestratorOfPane } from '../app/routes.ts';
import { WIDE_QUERY } from '../theme.ts';
import { AgentDrawer, type Sheet } from '../app/AgentDrawer.tsx';
import { settingsDesk } from '../app/nav.ts';
import { closeDeskDrawer, DeskDrawer } from '../desk/DeskDrawer.tsx';
import { DeskPanel } from '../desk/DeskPanel.tsx';
import { deskTopbar, Pane, paneViewOnState } from './Pane.tsx';
import { read, state as recorded, transcript } from '../../test/contract.gen.ts';
import { fakeMedia, fire, render } from '../../test/render.ts';

// The socket: pane-view.ts subscribes itself; the test delivers messages to whoever listens.
const wsListeners = new Set<(msg: WsMessage) => void>();
vi.mock('../shared/ws.ts', () => ({
  onWsMessage: (fn: (msg: WsMessage) => void) => { wsListeners.add(fn); return () => { wsListeners.delete(fn); }; },
  wsSendWatch: () => {},
}));

// The bridge: every request waits until the test answers it.
interface Req { method: string; url: string; body: any; answered: boolean; answer: (status: number, body: unknown) => void }
let reqs: Req[];
const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
async function answer(match: string, body: unknown, status = 200, nth = 0): Promise<void> {
  const r = reqs.filter((q) => !q.answered && `${q.method} ${q.url}`.includes(match))[nth]; // nth: the nth still open
  assert.ok(r, `no open request ${match} (open: ${reqs.filter((q) => !q.answered).map((q) => `${q.method} ${q.url}`).join(', ')})`);
  r.answered = true;
  await act(async () => { r.answer(status, body); await flush(); });
}
const posts = (paneId: string) => reqs.filter((q) => q.method === 'POST' && q.url === `/api/panes/${paneId}/input`).map((q) => q.body);
const BOOM = { error: { code: 'x', message: 'boom' } };
const P2_INPUT = 'POST /api/panes/p2/input';

const fresh = (): AppState => structuredClone(recorded); // p1 claude working, p2 a shell, p7 codex; the orchestrator "personal" runs (hl:personal)
let desktop: boolean;
let unmount: () => Promise<void>;
let container: HTMLElement;

const noActions = () => ({ rename: () => {}, clear: () => {}, stop: () => {} });
/** A pane as mounted, in its drawer over `back`; a Desk with its topbar's slots, then the screen, and (a phone's) its drawer of Desks. */
async function show(paneId: string, desk = false, back = '#/desk/work', name = desk ? orchestratorOfPane(store.appState, paneId)?.name : undefined): Promise<void> {
  store.view.activePaneId = paneId;
  store.view.deskMode = desk;
  store.view.paneBackRoute = back;
  store.view.paneOverBase = false;
  const t = deskTopbar(paneId, name ?? '');
  ({ container, unmount } = await render(desk ? <><div id="tb">{t.left}{t.title}{t.right}</div><Pane paneId={paneId} desk name={name} /><DeskDrawer desk={name ?? null} dot={null} /></>
    : <AgentDrawer sheet={{ paneId, key: 1, open: true, opener: null, openedPane: paneId }} actions={noActions} />));
}
const showDesk = async (): Promise<void> => {
  location.hash = '#/desk/personal';
  await show('hl:personal', true);
};
const reopen = async (paneId: string, desk = false): Promise<void> => { await unmount(); await show(paneId, desk); };
const $ = <T extends HTMLElement = HTMLElement>(sel: string): T => container.querySelector<T>(sel)!;
const ta = () => $<HTMLTextAreaElement>('#pane-input');
// a pane's view toggle (Chat | Term): the mode on show, and a tap on a segment
const shownMode = (): string => $<HTMLInputElement>('#btn-view-toggle input:checked').value;
const pick = (mode: 'chat' | 'terminal'): Promise<void> => fire(() => $(`#btn-view-toggle [data-mode="${mode}"]`).click());
const type = (text: string) => fire(() => { ta().value = text; ta().dispatchEvent(new Event('input', { bubbles: true })); });
/** A keydown on the composer; true when it was not prevented (a newline goes in). */
async function key(init: KeyboardEventInit & { keyCode?: number }): Promise<boolean> {
  let ok = true;
  await fire(() => { ok = ta().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...init })); });
  return ok;
}
const drafts = (): Record<string, string> => JSON.parse(localStorage.getItem('herdr_drafts') ?? '{}');
/** p1, which the app opens on the view last picked for it (in memory, for the app's life), back on its chat. */
async function p1BackToChat(): Promise<void> {
  for (const q of reqs) q.answered = true; // the views before: gone
  await show('p1');
  if (reqs.some((q) => !q.answered && q.url.startsWith('/api/panes/p1/read?source=visible'))) await answer('/api/panes/p1/read?source=visible', read[1]);
  await answer('/api/panes/p1/transcript', transcript[0]);
  await pick('chat');
}

beforeEach(() => {
  reqs = [];
  unmount = async () => {};
  vi.stubGlobal('fetch', (url: string, init: RequestInit = {}) => new Promise((res) => {
    reqs.push({ method: init.method ?? 'GET', url, body: init.body === undefined ? undefined : JSON.parse(String(init.body)), answered: false,
      answer: (status, body) => res({ ok: status < 400, status, json: async () => body }) });
  }));
  desktop = true;
  vi.stubGlobal('matchMedia', (q: string) => ({ matches: q === '(hover: hover) and (pointer: fine)' && desktop }));
  localStorage.clear();
  clearToasts();
  store.seenDone = {};
  location.hash = '#/desk/work';
  setAppState(fresh());
});
afterEach(async () => {
  // a send left in flight would keep its text in Pane.tsx's sendingDrafts, which outlives the test
  await act(async () => {
    for (const q of reqs) if (!q.answered && q.method === 'POST') { q.answered = true; q.answer(200, { ok: true }); }
    for (let i = 0; i < 20; i++) await Promise.resolve();
  });
  await unmount();
  vi.unstubAllGlobals();
});

describe('composer', () => {
  it('on a PC Enter sends the text with enter, not a newline', async () => {
    await show('p2');
    await type('ls');
    assert.equal(await key({}), false, 'the Enter is prevented');
    assert.deepEqual(posts('p2'), [{ text: 'ls', enter: true }]);
  });

  it('a sent message leaves the field empty', async () => {
    await show('p2');
    await type('ls');
    await key({});
    await answer(P2_INPUT, { ok: true });
    assert.equal(ta().value, '');
  });

  it.each<[string, KeyboardEventInit & { keyCode?: number }, boolean]>([
    ['Shift+Enter', { shiftKey: true }, true],
    ['Ctrl+Enter', { ctrlKey: true }, true],
    ['Alt+Enter', { altKey: true }, true],
    ['Meta+Enter', { metaKey: true }, true],
    ['an IME Enter (isComposing)', { isComposing: true }, true],
    ['an IME Enter (keyCode 229)', { keyCode: 229 }, true],
    ['Enter on a touch device', {}, false],
  ])('%s inserts a newline', async (_, init, pc) => {
    await show('p2');
    await type('ls');
    desktop = pc;
    assert.equal(await key(init), true);
    assert.deepEqual(posts('p2'), []);
  });

  it('a held Enter (auto-repeat) sends once', async () => {
    await show('p2');
    await type('ls');
    await key({});
    assert.equal(await key({ repeat: true }), false);
    assert.equal(posts('p2').length, 1);
  });

  it.each([['p1', 'claude', { clear: true }], ['p7', 'codex', {}]])('a send on %s (%s) asks for clear only on a claude pane', async (paneId, _, extra) => {
    await show(paneId);
    await type('hi');
    await fire(() => $('#btn-send-enter').click());
    assert.deepEqual(posts(paneId), [{ text: 'hi', enter: true, ...extra }]);
  });

  it("a pane's composer has no + for images (a headless Desk's only)", async () => {
    await show('p1');
    assert.ok(container.querySelector('#btn-attach') === null);
  });

  it('sends nothing empty', async () => {
    await show('p2');
    await fire(() => $('#btn-send-enter').click());
    assert.equal(posts('p2').length, 0);
  });

  it('keeps what is typed while a send is in flight', async () => {
    await show('p2');
    await type('ls');
    await key({});
    await type('ls -l');
    await answer(P2_INPUT, { ok: true });
    assert.equal(ta().value, 'ls -l');
  });

  it('a failed send keeps its text and says why', async () => {
    await show('p2');
    await type('bad');
    await key({});
    await answer(P2_INPUT, BOOM, 500);
    assert.equal(ta().value, 'bad');
    assert.deepEqual(getToasts().map((t) => `${t.title}: ${t.body}`), ['Send failed: boom']);
  });

  it('keeps an unsent draft per pane and per Desk, stored, across leaving and reopening', async () => {
    await show('p2');
    await type('p2 draft');
    await reopen('p1');
    assert.equal(ta().value, '', "another pane's composer");
    await type('p1 draft');
    location.hash = '#/desk/personal';
    await reopen('hl:personal', true);
    assert.equal(ta().value, '', "the Desk's composer");
    await type('desk draft');
    await reopen('p2');
    assert.equal(ta().value, 'p2 draft');
    await reopen('p1');
    assert.equal(ta().value, 'p1 draft');
    await reopen('hl:personal', true);
    assert.equal(ta().value, 'desk draft');
    assert.deepEqual(drafts(), { 'pane:p1': 'p1 draft', 'pane:p2': 'p2 draft', 'home:personal': 'desk draft' });
  });

  it('a failed send keeps the draft for the next open', async () => {
    await show('p2');
    await type('p2 draft');
    await key({});
    await answer(P2_INPUT, BOOM, 500);
    await reopen('p2');
    assert.equal(ta().value, 'p2 draft');
  });

  it('a composer reopened while its draft is sent shows none of it, which stays stored until sent', async () => {
    await show('p2');
    await type('p2 draft');
    await key({});
    await reopen('p2');
    assert.equal(ta().value, '', 'not shown, so not sent twice');
    assert.equal(drafts()['pane:p2'], 'p2 draft', 'stored: a reload mid-send keeps it');
  });

  it('a draft sent while its composer was reopened is forgotten once sent', async () => {
    await show('p2');
    await type('p2 draft');
    await key({});
    await reopen('p2');
    await answer(P2_INPUT, { ok: true });
    assert.equal(ta().value, '');
    await reopen('p2');
    assert.equal(ta().value, '');
  });

  it('a draft edited mid-send back to what went out is forgotten once sent', async () => {
    await show('p2');
    await type('a');
    await key({});
    await type('ab');
    await type('a');
    await answer(P2_INPUT, { ok: true });
    await reopen('p2');
    assert.equal(ta().value, '');
  });

  it('of two failed sends the last one stays the draft', async () => {
    await show('p2');
    await type('one');
    await key({});
    await type('two');
    await key({});
    await answer(P2_INPUT, BOOM, 500);
    await answer(P2_INPUT, BOOM, 500);
    await reopen('p2');
    assert.equal(ta().value, 'two');
  });

  /** "two" sent, then "three" while it is on its way, and two's send failed. */
  async function failedUnderANewerSend(): Promise<void> {
    await show('p2');
    await type('two');
    await key({});
    await type('three');
    await key({});
    await answer(P2_INPUT, BOOM, 500);
  }

  it('a failed send leaves a newer draft as it is', async () => {
    await failedUnderANewerSend();
    assert.equal(ta().value, 'three');
  });

  it("the newer send's success empties the field after an older one failed", async () => {
    await failedUnderANewerSend();
    await answer(P2_INPUT, { ok: true });
    assert.equal(ta().value, '');
  });

  it('a send failing after a newer one went brings its text back as the draft', async () => {
    await show('p2');
    await type('four');
    await key({});
    await type('five');
    await key({});
    await answer(P2_INPUT, { ok: true }, 200, 1); // five went
    await answer(P2_INPUT, BOOM, 500); // four didn't
    assert.equal(ta().value, 'four');
    await reopen('p2');
    assert.equal(ta().value, 'four');
  });

  it("a Desk's failed send keeps its text in the Desk's composer", async () => {
    await showDesk();
    await type('desk draft');
    await key({});
    await answer('POST /api/orchestrators/personal/send', BOOM, 500);
    assert.equal(ta().value, 'desk draft');
  });

  const storedKeys = (): void => {
    for (const k of [draftKey('p2'), draftKey('p99'), draftKey('p4', 'personal'), draftKey('', 'gone'), 'thread:personal:p2']) setDraft(k, k);
    for (const k of [draftKey('p4', 'personal'), draftKey('', 'gone')]) setQuote(k, k);
  };

  it('keeps every draft and quote while herdr is out of reach', () => {
    storedKeys();
    setAppState({ ...fresh(), connected: false, workspaces: [], orchestrators: [] });
    assert.deepEqual(Object.keys(drafts()), ['pane:p2', 'pane:p99', 'home:personal', 'home:gone', 'thread:personal:p2']);
    assert.deepEqual(Object.keys(JSON.parse(localStorage.getItem('herdr_draft_quotes')!)), ['home:personal', 'home:gone']);
  });

  it('drops the drafts and quotes of panes and orchestrators the State no longer has, and thread reply drafts', () => {
    storedKeys();
    setAppState(fresh());
    assert.deepEqual(drafts(), { 'pane:p2': 'pane:p2', 'home:personal': 'home:personal' });
    assert.deepEqual(JSON.parse(localStorage.getItem('herdr_draft_quotes')!), { 'home:personal': 'home:personal' });
  });

  it('a failed send of a pane closed meanwhile stores no draft for its id, which herdr reuses', async () => {
    setDraft(draftKey('p2'), 'ls');
    await show('p2');
    await key({});
    const gone = fresh();
    for (const ws of gone.workspaces) for (const t of ws.tabs) t.panes = t.panes.filter((p) => p.paneId !== 'p2');
    setAppState(gone);
    await answer(P2_INPUT, BOOM, 500);
    assert.ok(!('pane:p2' in drafts()));
  });

  it('keeps the same textarea and what is typed in it across state pushes', async () => {
    await showDesk();
    await type('half-typed');
    const node = ta();
    for (const status of ['working', 'idle', 'working'] as const) {
      const s = fresh();
      s.orchestrators[0].headless.status = status;
      await fire(() => setAppState(s));
    }
    assert.ok(ta() === node, 'the same textarea');
    assert.equal(ta().value, 'half-typed');
  });
});

describe('answer panel', () => {
  const ASK = ['─'.repeat(28), ' ☐ Fruit', 'Pick a fruit', '', '❯ 1. apple', '  2. banana', '  3. cherry',
    'Enter to select · ↑/↓ to navigate · Esc to cancel'].join('\n');
  /** p6, a claude pane blocked on a question, on its chat. */
  async function blocked(): Promise<void> {
    await show('p6');
    await answer('/transcript', transcript[0]);
    await answer('/read?source=visible&format=ansi', { ansi: ASK });
  }
  const options = () => [...container.querySelectorAll<HTMLButtonElement>('#chat-prompt .ask-opt')];

  it("shows the prompt's options between the pane body and the input bar while the pane is blocked in chat", async () => {
    await blocked();
    const panel = $('#chat-prompt');
    assert.ok(panel.previousElementSibling === $('#pane-view') && panel.nextElementSibling === $('.input-bar'));
    assert.deepEqual(options().map((b) => b.textContent), ['1apple', '2banana', '3cherry']);
  });

  it('a double tap on an option sends one press, with the prompt it expects', async () => {
    await blocked();
    await fire(() => options()[1].click());
    await fire(() => options()[1].click());
    assert.equal(posts('p6').length, 1);
    assert.equal(posts('p6')[0].press, '2');
    assert.ok(posts('p6')[0].expect_prompt, 'expect_prompt is set');
  });

  it('goes once the pane an answer was sent to works again', async () => {
    await blocked();
    await fire(() => options()[1].click());
    const s = fresh();
    s.workspaces[1].tabs[0].panes.find((p) => p.paneId === 'p6')!.agent!.status = 'working';
    await fire(() => { setAppState(s); paneViewOnState(); });
    assert.equal(container.querySelector('#chat-prompt'), null);
  });
});

describe('quick keys', () => {
  it('POSTs each of the 12 payloads exactly once', async () => {
    await show('p2');
    const keys = [...container.querySelectorAll<HTMLButtonElement>('.qkey')];
    assert.deepEqual(keys.map((b) => b.textContent), ['Enter', '⌫', 'Esc', 'Ctrl+C', '↑', '↓', 'Tab', 'y', 'n', '1', '2', '3']);
    for (const b of keys) await fire(() => b.click());
    assert.deepEqual(posts('p2'), [
      { keys: ['enter'] }, { keys: ['backspace'] }, { keys: ['esc'] }, { keys: ['ctrl+c'] }, { keys: ['up'] }, { keys: ['down'] },
      { keys: ['tab'] }, { text: 'y', enter: true }, { text: 'n', enter: true }, { text: '1' }, { text: '2' }, { text: '3' },
    ]);
  });
});

describe('pane header', () => {
  const wide = () => vi.stubGlobal('matchMedia', (q: string) => ({ matches: q === WIDE_QUERY, addEventListener() {}, removeEventListener() {} }));

  it.each([['a phone', false, 'true'], ['a wide screen (the sidebar beside it usable)', true, 'false']])('on %s its sheet has aria-modal %s', async (_, isWide, modal) => {
    if (isWide) wide();
    await show('p2');
    assert.equal($('[role="dialog"]').getAttribute('aria-modal'), modal);
  });

  describe('on a wide screen, a close gives the focus back', () => {
    let set: (s: Sheet) => void;
    let screen: (k: number) => void;
    let outside: HTMLButtonElement;
    function Host({ opener }: { opener: HTMLElement | null }) {
      const [s, setS] = useState<Sheet>({ paneId: 'p2', key: 1, open: true, opener, openedPane: 'p2' });
      const [k, setK] = useState(0); // the screen under it drawn afresh (a Desk): a new chip
      set = setS;
      screen = setK;
      return <><aside id="sidebar"><button id="side">a</button></aside><main id="screen" key={k}><button data-pane-id="p2">chip</button></main><AgentDrawer sheet={s} actions={noActions} /></>;
    }
    /** The drawer, open on p2, opened from `opener`. */
    async function host(opener: HTMLElement | null): Promise<void> {
      ({ container, unmount } = await render(<Host opener={opener} />));
    }
    // closed on p7, opened on p2 (pane to pane in between): the chip is p2's
    const close = (opener: HTMLElement | null) => fire(() => set({ paneId: 'p7', key: 3, open: false, opener, openedPane: 'p2' }));
    beforeEach(() => {
      wide();
      outside = document.body.appendChild(document.createElement('button'));
    });
    afterEach(() => outside.remove());

    it('to its opener', async () => {
      await host(outside);
      assert.ok(document.activeElement === $('.agent-drawer-head'), 'the drawer had it');
      await close(outside);
      assert.ok(document.activeElement === outside);
    });

    it("its opener gone, to the new screen's control for the pane it opened on", async () => {
      await host(outside);
      outside.remove();
      await fire(() => screen(1));
      await close(outside);
      assert.ok(document.activeElement === $('#screen [data-pane-id="p2"]'));
    });

    it("the pane it opened on gone too, to the control for the pane on show", async () => {
      await host(outside);
      outside.remove();
      await fire(() => set({ paneId: 'p2', key: 4, open: false, opener: outside, openedPane: 'p9' })); // p9 cleared into p2: no p9 chip
      assert.ok(document.activeElement === $('#screen [data-pane-id="p2"]'));
    });

    it('not from the sidebar, where the user took it', async () => {
      await host(null);
      $('#side').focus();
      await close(null);
      assert.ok(document.activeElement === $('#side'));
    });
  });

  const head = () => $('.agent-drawer-head').textContent!.replace(/[⋮]/g, ''); // ✕ is an icon

  it('names the agent, its model from the State and where it is', async () => {
    await show('p1');
    assert.equal(head(), 'claude· Opus 5.5 · repo / oneChatTerm');
  });

  it('keeps its title once the pane is gone', async () => {
    await show('p1');
    const s = fresh();
    s.workspaces[0].tabs[0].panes.splice(0, 1);
    await fire(() => setAppState(s));
    assert.match(head(), /claude· Opus 5.5 · repo \/ one/);
  });

  it('✕ closes it onto the screen it was opened over', async () => {
    location.hash = '#/pane/p1'; // opened afresh: its close replaces it with the screen under it
    await show('p1', false, '#/desk/personal');
    await fire(() => $('#btn-drawer-close').click());
    assert.equal(location.hash, '#/desk/personal');
  });

  it('shows the view toggle once the pane has a transcript', async () => {
    await show('p1');
    const toggle = $('#btn-view-toggle');
    assert.equal(toggle.style.display, 'none');
    await answer('/transcript', transcript[0]);
    assert.equal(toggle.style.display, '');
    assert.equal(toggle.textContent, 'ChatTerm');
  });

  it('a Claude pane opens on its chat', async () => {
    await show('p1');
    await answer('/transcript', transcript[0]);
    assert.equal(shownMode(), 'chat');
  });

  it('a pick switches the view, kept in memory only', async () => {
    await show('p1');
    await answer('/transcript', transcript[0]);
    await pick('terminal');
    assert.equal(shownMode(), 'terminal');
    assert.equal(localStorage.getItem('herdr_pane_view'), null, 'nothing stored');
    await pick('chat');
    assert.equal(shownMode(), 'chat');
  });

  it('a reopened pane opens on the view picked for it', async () => {
    await show('p1');
    await answer('/transcript', transcript[0]);
    await pick('terminal');
    await unmount();
    for (const q of reqs) q.answered = true; // the view before: gone
    await show('p1'); // its screen first, then the transcript shows the toggle
    await answer('/api/panes/p1/read?source=visible', read[1]);
    await answer('/api/panes/p1/transcript', transcript[0]);
    assert.equal(shownMode(), 'terminal');
    await pick('chat');
  });

  it("a pane's pick leaves another pane opening on its chat", async () => {
    await show('p1');
    await answer('/transcript', transcript[0]);
    await pick('terminal');
    await unmount();
    await show('p6');
    assert.equal(store.view.paneViewMode, 'chat');
    await unmount();
    await p1BackToChat();
  });
});

describe('read-only chat', () => {
  const bar = () => $('#pane-input').closest<HTMLElement>('.input-bar')!;
  /** p1, claude and working, on its chat with its transcript. */
  async function onChat(): Promise<void> {
    await show('p1');
    await answer('/transcript', transcript[0]);
  }

  it("a pane's chat hides its composer and keys", async () => {
    await show('p1'); // on its chat at once
    assert.equal(bar().style.display, 'none');
    await answer('/transcript', transcript[0]);
    assert.equal(bar().style.display, 'none');
  });

  it("■ Interrupt in a working pane's chat sends Esc", async () => {
    await onChat();
    await fire(() => $('#btn-pane-interrupt').click());
    assert.deepEqual(posts('p1'), [{ keys: ['esc'] }]);
  });

  it("a pane's terminal shows its composer and keys, and no ■ (it has Esc)", async () => {
    await onChat();
    await pick('terminal');
    assert.equal(bar().style.display, '');
    assert.equal($('#quickkey-row').style.display, '');
    assert.ok(!$('#btn-pane-interrupt'));
    await pick('chat');
  });

  it("what is typed in the terminal's composer stays across a switch to the chat and back", async () => {
    await onChat();
    await pick('terminal');
    await type('typed in the terminal');
    await pick('chat');
    await pick('terminal');
    assert.equal(ta().value, 'typed in the terminal');
    await pick('chat');
  });

  it('■ shows only while it works', async () => {
    const s = fresh();
    s.workspaces[0].tabs[0].panes[0].agent!.status = 'idle';
    setAppState(s);
    await onChat();
    assert.ok(!$('#btn-pane-interrupt'));
    s.workspaces[0].tabs[0].panes[0].agent!.status = 'working';
    await fire(() => setAppState(structuredClone(s)));
    assert.ok($('#btn-pane-interrupt'));
  });

  it('a pane without a transcript (its terminal) has them', async () => {
    await show('p2'); // a shell
    await answer('/read?source=visible', read[1]);
    await answer('/transcript', { available: false });
    assert.equal(bar().style.display, '');
  });
});

describe('the chat’s ↓', () => {
  const jump = () => $<HTMLButtonElement>('#btn-chat-bottom');
  const log = () => $('#chat-log');
  // happy-dom lays nothing out: the log is 500px tall, each item 100px over 1800px of the rest
  const layout = (): void => {
    Object.defineProperty(log(), 'scrollHeight', { configurable: true, get: () => 1800 + 100 * log().querySelectorAll('.chat-item').length });
    Object.defineProperty(log(), 'clientHeight', { configurable: true, get: () => 500 });
  };
  const scroll = (top: number): Promise<void> => fire(() => { log().scrollTop = top; log().dispatchEvent(new Event('scroll')); });
  const more = (paneId: string): Promise<void> => fire(() => {
    for (const fn of wsListeners) fn({ type: 'transcript_items', paneId, available: true, sessionId: transcript[0].sessionId!,
      items: [{ kind: 'assistant', text: 'more', sidechain: false }], cursor: 300, reset: false });
  });
  /** `paneId`'s chat on show, at its newest message, as a browser tells its jump there. */
  async function atEnd(paneId = 'p1', desk = false): Promise<void> {
    if (desk) await showDesk();
    else await show(paneId); // p1 working: ■ Interrupt under its chat
    layout();
    await answer('/transcript', transcript[0]);
    await scroll(log().scrollTop);
  }
  const indicator = () => container.querySelector('.mantine-Indicator-indicator');
  beforeEach(() => { vi.stubGlobal('matchMedia', (q: string) => ({ matches: q === '(prefers-reduced-motion: reduce)' })); });

  it("a pane's ↓ is hidden at the chat's newest message", async () => {
    await atEnd();
    assert.ok(!jump());
  });

  it('shows, with no dot, while the chat is scrolled up', async () => {
    await atEnd();
    await scroll(100);
    assert.equal(jump().getAttribute('aria-label'), 'Jump to the latest message');
    assert.ok(!indicator());
  });

  it('sits over the chat, above the bar under it', async () => {
    await atEnd();
    await scroll(100);
    assert.match(jump().parentElement!.className, /(^| )bottom-3( |$)/);
  });

  it('new messages leave the chat where the user reads and put a dot on it', async () => {
    await atEnd();
    await scroll(100);
    await more('p1');
    assert.equal(log().scrollTop, 100);
    assert.equal(jump().getAttribute('aria-label'), 'Jump to the latest message (new messages)');
    assert.ok(indicator());
  });

  it('with nothing under the chat it sits above the home indicator', async () => {
    await atEnd();
    await scroll(100);
    const s = fresh();
    s.workspaces[0].tabs[0].panes[0].agent!.status = 'idle';
    await fire(() => setAppState(s));
    assert.match(jump().parentElement!.className, /bottom-\[calc\(var\(--safe-bottom\)\+12px\)\]/);
  });

  it('a tap goes to the newest message at once (reduced motion) and hides it', async () => {
    await atEnd();
    await scroll(100);
    await more('p1');
    await fire(() => jump().click());
    assert.equal(log().scrollTop, log().scrollHeight);
    assert.ok(!jump());
  });

  it("a Desk's works the same", async () => {
    await atEnd('hl:personal', true);
    await scroll(0);
    await fire(() => jump().click());
    assert.equal(log().scrollTop, log().scrollHeight);
    assert.ok(!jump());
  });
});

describe('Desk', () => {
  const desk = async (s: AppState = fresh()): Promise<void> => {
    setAppState(s);
    await showDesk();
    await hashSettled(); // its hashchange, which would close a popover opened before it
  };
  afterEach(() => closeDeskDrawer()); // its registry outlives a test
  // happy-dom fires hashchange on a timer
  const hashSettled = (): Promise<void> => act(() => new Promise<void>((r) => { setTimeout(r, 0); }));
  // Mantine puts the focus back 10 ms on
  const later = (): Promise<void> => fire(() => new Promise<void>((res) => { setTimeout(res, 30); }));
  const working = (): AppState => {
    const s = fresh();
    s.orchestrators[0].headless.status = 'working';
    return s;
  };
  // the drawer's agent rows, its Desk's (not Other's): pane id and status shown, in order
  const rows = (): string[] => [...container.querySelectorAll<HTMLElement>('[data-desk-drawer] :is([data-panel=needs], [data-panel=agents]) .agent-row')]
    .map((r) => `${r.dataset.paneId}:${r.querySelector<HTMLElement>('.status-badge')!.dataset.status}`);
  const told = () => $('#screen-pane > [role="status"]').textContent;

  it("a phone's topbar shows the Desk's square, its name and its state", async () => {
    await desk();
    assert.equal($('#tb #btn-desks').textContent, 'P', 'its square: its first letter, no count (nothing waits at work)');
    assert.equal($('#btn-desks').getAttribute('aria-label'), 'Desks');
    assert.equal($('#tb #desk-title').textContent, 'Personal');
    assert.equal($('#tb .desk-state').textContent, 'ready');
  });

  it("a phone's topbar has no Needs you with nothing waiting, nor ⚙ (its drawer's rail has it), switcher, counts, view toggle or ⋮ without actions", async () => {
    await desk();
    assert.equal(container.querySelector('[data-action="needs"]'), null);
    assert.ok(!container.querySelector('#btn-settings') && !container.querySelector('.desk-switch') && !container.querySelector('.desk-counts'));
    assert.ok(container.querySelector('#btn-view-toggle') === null && container.querySelector('#btn-desk-menu') === null);
  });

  it('its square opens its drawer of Desks, the rail then its column', async () => {
    await desk();
    assert.equal(container.querySelector('[data-desk-drawer]'), null, 'closed until tapped');
    await fire(() => $('#btn-desks').click());
    assert.ok($('[data-desk-drawer] #desk-rail') && $('[data-desk-drawer] #desk-panel-name').textContent === 'Personal');
    assert.equal($('#btn-desks').getAttribute('aria-expanded'), 'true');
  });

  it("its drawer lists its account's agents, most urgent first", async () => {
    await desk();
    await fire(() => $('#btn-desks').click());
    assert.deepEqual(rows(), ['p1:working', 'p3:done', 'p4:idle']);
  });

  /** p3's Ask, from its row's menu in the drawer of Desks. */
  async function askP3(): Promise<void> {
    await desk();
    await fire(() => $('#btn-desks').click());
    await fire(() => $('[data-desk-drawer] [data-agent-menu="p3"]').click());
    await fire(() => $('[data-agent-more="p3"] [data-action="ask"]').click());
  }

  it("a row's Ask in the drawer closes it and quotes the agent in the composer", async () => {
    await askP3();
    assert.equal(container.querySelector('[data-desk-drawer]'), null);
    assert.equal($('#composer-quote').dataset.quoteOf, 'agent');
    assert.equal($('#composer-quote').textContent, 'Asking about an agentw-review — レビューの指摘を直す');
  });

  it("a row's Ask in the drawer leaves the focus in the composer, to type the question", async () => {
    await askP3();
    await later();
    assert.ok(document.activeElement === ta());
  });

  it("the quote's × drops it", async () => {
    await askP3();
    await fire(() => $('#composer-quote [aria-label="Cancel the question about the agent"]').click());
    assert.equal(container.querySelector('#composer-quote'), null);
  });

  /** p3's Stop agent…, from its row's menu in the drawer of Desks: its confirm's Keep. */
  async function stopP3(): Promise<HTMLElement> {
    await desk();
    await fire(() => $('#btn-desks').click());
    await fire(() => $('[data-desk-drawer] [data-agent-menu="p3"]').click());
    await fire(() => $('[data-agent-more="p3"] [data-action="stop"]').click());
    return $('[data-desk-drawer] [data-agent-stop="p3"] [data-action="stop-keep"]');
  }

  it("a row's Stop agent… turns the row into its confirm, the focus on Keep", async () => {
    const keep = await stopP3();
    assert.ok(document.activeElement === keep);
  });

  it("Escape on the confirm is its Keep, the drawer staying open", async () => {
    const keep = await stopP3();
    await fire(() => keep.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    assert.ok(container.querySelector('[data-desk-drawer]'), 'the drawer stays open');
    assert.ok(!container.querySelector('[data-agent-stop="p3"]') && container.querySelector('[data-desk-drawer] .agent-row[data-pane-id="p3"]'), 'the row back');
  });

  it("that Escape's repeats, the key held, leave the drawer open", async () => {
    const keep = await stopP3();
    await fire(() => keep.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    await fire(() => document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, repeat: true })));
    assert.ok(container.querySelector('[data-desk-drawer]'));
  });

  describe("the Desk column's rows (a PC's sidebar)", () => {
    let side: Awaited<ReturnType<typeof render>>;
    const $$ = (sel: string): HTMLElement => side.container.querySelector<HTMLElement>(sel)!;
    const row = () => $$('#desk-panel .agent-row[data-pane-id="p3"]');
    beforeEach(async () => {
      fakeMedia(WIDE_QUERY, true);
      await desk();
      side = await render(<DeskPanel name="personal" />); // the sidebar's, beside it (App.tsx)
      row().focus(); // as the press of a click does
      await fire(() => row().click());
    });
    afterEach(() => side.unmount());

    it("a row's Ask leaves the focus in the composer, not back on the row as its menu closes", async () => {
      await fire(() => $$('[data-agent-more="p3"] [data-action="ask"]').click());
      await later();
      assert.ok(document.activeElement === ta());
    });

    it('a click on the row closes its menu, the focus back on the row', async () => {
      await fire(() => $$('[data-agent-more="p3"]').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })));
      assert.ok(document.activeElement === $$('[data-agent-more="p3"] [data-action="herdr"]'), 'the focus in the menu');
      await fire(() => row().click()); // not Escape: Mantine's puts the focus back whatever the menu was told
      assert.ok(!side.container.querySelector('[data-agent-more="p3"]'));
      await later();
      assert.ok(document.activeElement === row());
    });
  });

  /** p6 blocked under personal, and work running too, its account running p6 and p7. */
  const blockedHereAndThere = (): AppState => {
    const s = fresh();
    s.orchestrators[0].agents!.push('p6');
    s.orchestrators[1].paneId = 'hl:work';
    s.orchestrators[1].headless.status = 'idle';
    s.orchestrators[1].agents = ['p6', 'p7'];
    return s;
  };

  it('Needs you counts what waits on the user at this Desk', async () => {
    await desk(blockedHereAndThere());
    assert.equal($('[data-action="needs"]').textContent, 'Needs you · 1');
    assert.equal($('[data-action="needs"]').dataset.blocked, '1');
  });

  it('its square counts what waits on the user at the other Desks', async () => {
    await desk(blockedHereAndThere());
    assert.equal($('#btn-desks .desk-needs').textContent, '1');
    assert.equal($('#btn-desks').getAttribute('aria-label'), 'Desks, 1 waiting on you at the others');
  });

  it('Needs you opens its drawer, the one waiting under its needs and then the rest', async () => {
    await desk(blockedHereAndThere());
    await fire(() => $('[data-action="needs"]').click());
    assert.deepEqual(rows(), ['p6:blocked', 'p1:working', 'p3:done', 'p4:idle']);
    assert.ok($('[data-desk-drawer] [data-panel="needs"] .agent-row[data-pane-id="p6"]'));
  });

  it('✕ closes its drawer', async () => {
    await desk(blockedHereAndThere());
    await fire(() => $('[data-action="needs"]').click());
    await fire(() => $('#btn-desk-drawer-close').click());
    assert.equal(container.querySelector('[data-desk-drawer]'), null);
  });

  const todo = (id: string, text: string, due: number | null = null) => ({ id, text, agent: null, url: null, due, createdAt: 0 });
  /** personal: one item due now and one later; work: one due now, and no agents, so its count is its item alone. */
  const withTodos = (): AppState => {
    const s = fresh();
    s.orchestrators[0].todos = [todo('a1b2c3', 'merge PR #119'), todo('d4e5f6', 'later on', Date.now() + 3_600_000)];
    s.orchestrators[1].agents = [];
    s.orchestrators[1].todos = [todo('0a0b0c', 'log in')];
    return s;
  };
  it('Needs you counts the to-do items due now, with nothing blocked', async () => {
    await desk(withTodos());
    assert.equal($('[data-action="needs"]').textContent, 'Needs you · 1');
  });

  it("its square counts the other Desks' to-do items due now", async () => {
    await desk(withTodos());
    assert.equal($('#btn-desks .desk-needs').textContent, '1');
  });

  it('its drawer lists the to-do item due now', async () => {
    await desk(withTodos());
    await fire(() => $('[data-action="needs"]').click());
    assert.deepEqual([...container.querySelectorAll<HTMLElement>('[data-desk-drawer] .desk-todo')].map((r) => r.dataset.todo), ['a1b2c3']);
  });

  // one test: a tick not undone stays in Todos.tsx's module for its undo window, past the test
  it('a ticked item is out of the count at once, and back in it on Undo', async () => {
    await desk(withTodos());
    await fire(() => $('[data-action="needs"]').click());
    await fire(() => $('[data-desk-drawer] [data-todo="a1b2c3"] [data-action="todo-check"]').click());
    assert.equal($('[data-action="needs"]').textContent, 'To-do · 1', 'not once its undo window is over');
    await fire(() => $('[data-desk-drawer] [data-todo-undo="a1b2c3"] [data-action="todo-undo"]').click());
    assert.equal($('[data-action="needs"]').textContent, 'Needs you · 1');
  });

  /** personal with one item due later alone, work with none. */
  const onlyLater = (): AppState => {
    const s = withTodos();
    s.orchestrators[0].todos = [todo('d4e5f6', 'later on', Date.now() + 3_600_000)];
    s.orchestrators[1].todos = [];
    return s;
  };

  it('with only items due later Needs you is a dim To-do, and no badge for Desks with none', async () => {
    await desk(onlyLater());
    assert.equal($('[data-action="needs"]').textContent, 'To-do · 1');
    assert.equal(container.querySelector('#btn-desks .desk-needs'), null);
  });

  it('its drawer keeps an item due later under Later', async () => {
    await desk(onlyLater());
    await fire(() => $('[data-action="needs"]').click());
    assert.equal($('[data-desk-drawer] [data-action="todo-later"]').textContent, 'Later (1) ›');
    assert.equal(container.querySelector('[data-desk-drawer] .desk-todo'), null);
  });

  it("its composer names it", async () => {
    await desk();
    assert.equal($('#pane-input').getAttribute('placeholder'), 'Message Personal…');
  });

  it('has no terminal: no view toggle and no terminal keys, its transcript or not', async () => {
    await desk();
    await answer('/transcript', transcript[0]); // an orchestrator always opens as chat, at once
    assert.ok(container.querySelector('#btn-view-toggle') === null && container.querySelector('#quickkey-row') === null && container.querySelectorAll('.qkey').length === 0);
  });

  it("■ on its chat's typing bubble while it works, named, and no line of its own", async () => {
    await desk(working());
    assert.ok(container.querySelector('#desk-activity') === null);
    assert.equal($('#chat-log [data-typing] #btn-desk-interrupt').getAttribute('aria-label'), 'Interrupt');
  });

  it('a screen reader hears whether the orchestrator works, once a push, not each tool', async () => {
    await desk();
    const heard: string[] = [];
    for (const status of ['working', 'idle', 'working'] as const) {
      const s = fresh();
      s.orchestrators[0].headless.status = status;
      await fire(() => setAppState(s));
      heard.push(told()!);
    }
    const said = 'The orchestrator is working on a reply.';
    assert.deepEqual(heard, [said, '', said]);
  });

  it('once it stops working its ■ goes and its state reads ready', async () => {
    await desk(working());
    assert.equal($('.desk-state').textContent, 'working…');
    await fire(() => { setAppState(fresh()); paneViewOnState(); }); // App.tsx's, on each State
    assert.ok(container.querySelector('#btn-desk-interrupt') === null);
    assert.equal(told(), '');
    assert.equal($('.desk-state').textContent, 'ready');
  });

  it("on a PC the topbar is its header: its state alone, in its status's color", async () => {
    fakeMedia(WIDE_QUERY, true);
    await desk(working());
    assert.ok($('#tb .desk-state'));
    assert.match($('.desk-state').style.color, /working/);
    assert.equal($('.desk-state').textContent, 'working…');
    assert.ok(!$('#tb').textContent!.includes('Personal'), "not its name: the Desk's column has it");
    assert.ok(!$('#tb .desk-switch') && container.querySelector('#tb #btn-settings') === null, "no switcher or ⚙: the sidebar's");
  });

  it('on a PC its status bar has its warnings alone (the recorded reviews schedule failed)', async () => {
    fakeMedia(WIDE_QUERY, true);
    await desk(working());
    assert.ok(container.querySelector('#desk-status .desk-row') === null);
    assert.ok($('#desk-status').textContent!.startsWith('⚠ Schedule reviews failing'));
  });

  it('going to a phone width puts its name back before its state', async () => {
    const setWide = fakeMedia(WIDE_QUERY, true);
    await desk();
    await setWide(false);
    assert.ok($('#tb #desk-title').textContent === 'Personal' && $('#tb .desk-state').textContent === 'ready');
  });

  const one = (): AppState => {
    const s = fresh();
    s.orchestrators = [s.orchestrators[0]];
    return s;
  };

  it("with one Desk its topbar still has its square, its name and its state", async () => {
    await desk(one());
    assert.equal($('#tb').textContent, 'PPersonalready');
  });

  it("with one Desk its drawer's rail has + for one more after it, then ⚙", async () => {
    await desk(one());
    await fire(() => $('#btn-desks').click());
    assert.deepEqual([...container.querySelectorAll<HTMLElement>('#desk-rail > a, #desk-rail > button')].map((e) => e.dataset.desk ?? e.id), ['personal', 'btn-desk-add', 'btn-settings']);
  });

  it("the rail's + opens Settings on one more Desk", async () => {
    await desk(one());
    await fire(() => $('#btn-desks').click());
    await fire(() => $('#btn-desk-add').click());
    assert.equal(settingsDesk(), '+');
  });

  it("a failing schedule's warning line says so, with its schedules a tap away", async () => {
    await desk();
    assert.match($('#desk-warnings [data-kind=schedules]').textContent!, /^⚠ Schedule reviews failing · .+Open$/);
  });
});
