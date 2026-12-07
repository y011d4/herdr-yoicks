// @vitest-environment happy-dom
// A headless orchestrator (hl:<name>): the pane made for it where panes are looked up, its routes and
// watch, and its Desk: chat only, its sends, question, ■, usage and warnings through
// /api/orchestrators/:name/*; the alerts, the Claude Code check and the [yoicks] notice.
import { afterEach, beforeEach, describe, it, vi } from 'vitest';
import assert from 'node:assert/strict';
import { act } from 'react';
import { DESKTOP_QUERY } from '../src/composer-keys.ts';
import { shownStatus } from '../src/dashboard-group.ts';
import { draftKey, getDraft, getQuote, getRepo, setDraft, setQuote, setRepo } from '../src/drafts.ts';
import { clearToasts, getToasts } from '../src/notify.ts';
import { openAgentNamed, settingsFieldAsked, settingsOpened } from '../src/nav.ts';
import { orchestratorOfPane, resolveRoute } from '../src/routes.ts';
import { closeThread, findPane, markPaneSeen, setAppState, setTopic, store } from '../src/store.ts';
import { WIDE_QUERY } from '../src/theme.ts';
import type { AppState, OrchestratorView, WsMessage, WsStateMessage } from '../src/types.ts';
import { Modals } from '../src/ui/Modals.tsx';
import { alsoLine, quoteLine } from '../src/transcript.ts';
import { closeDeskDrawer, DeskDrawer } from '../src/ui/DeskDrawer.tsx';
import { agentRepos, deskTopbar, Pane, paneViewOnState, resetRows, StoppedDesk, stoppedDeskTopbar, untilText, usageParts } from '../src/ui/Pane.tsx';
import { claudeCheckText } from '../src/ui/Settings.tsx';
import { watchMessages } from '../src/watch.ts';
import { config, messages, state as recorded, transcript } from './contract.gen.ts';
import { chatDom, fakeMedia, fire, render, settle } from './render.ts';

vi.mock('../src/ws.ts', () => ({
  onWsMessage: (_fn: (msg: WsMessage) => void) => () => {},
  wsSendWatch: () => {},
}));
// happy-dom has no canvas: a picked file becomes an attachment named after it, once `scaled` resolves
let scaled: Promise<void> = Promise.resolve();
vi.mock('../src/image.ts', async (orig) => ({ ...(await orig<typeof import('../src/image.ts')>()),
  toAttachment: async (f: File) => { await scaled; return { mediaType: 'image/jpeg', data: f.name }; } }));

// The recorded headless orchestrator "pilot" (Pilot): blocked on "Which fruit?" (id 1a2b3c4d), completionSeq 3,
// 5h 35% read long ago, ctx 12.5%, warnings silent (interrupt, clear) and unknown_event, a compaction done (64% → 12.5%, its figures in compactions).
const pilot = (): OrchestratorView => structuredClone((messages.find((m) => m.type === 'state' &&
  m.state.orchestrators.some((o) => o.name === 'pilot')) as WsStateMessage).state.orchestrators.find((o) => o.name === 'pilot')!);
function withPilot(edit: (p: OrchestratorView) => void = () => {}): AppState {
  const s = structuredClone(recorded);
  const p = pilot();
  edit(p);
  s.orchestrators.push(p);
  return s;
}
/** A storage that keeps nothing (full, or a private window), until the test ends. A stub, not a spy on Storage's setItem:
 *  happy-dom's localStorage no longer goes through one once it has been used. */
const noStorage = (): void => vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => { throw new Error('QuotaExceededError'); }, removeItem: () => {}, clear: () => {} });
const idle = (p: OrchestratorView): void => { p.headless!.status = 'idle'; p.headless!.pending = null; p.headless!.warnings = []; p.headless!.compact = null; };

interface Req { method: string; url: string; body: any; answered: boolean; answer: (status: number, body: unknown) => void }
let reqs: Req[];
const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
async function answer(match: string, body: unknown, status = 200): Promise<void> {
  const r = reqs.find((q) => !q.answered && `${q.method} ${q.url}`.includes(match));
  assert.ok(r, `no open request ${match} (open: ${reqs.filter((q) => !q.answered).map((q) => `${q.method} ${q.url}`).join(', ')})`);
  r.answered = true;
  await act(async () => { r.answer(status, body); await flush(); });
}
const posts = (action: string) => reqs.filter((q) => q.method === 'POST' && q.url === `/api/orchestrators/pilot/${action}`).map((q) => q.body);

let unmount: () => Promise<void>;
let container: HTMLElement;
async function desk(s: AppState, actions?: { clear: () => void; stop: () => void }): Promise<void> {
  setAppState(s);
  location.hash = '#/desk/pilot';
  store.view.activePaneId = 'hl:pilot';
  store.view.deskMode = true;
  const t = deskTopbar('hl:pilot', 'pilot', actions);
  ({ container, unmount } = await render(<><div id="tb">{t.left}{t.title}{t.right}</div><Pane paneId="hl:pilot" desk={true} actions={actions} name="pilot" />
    <DeskDrawer desk="pilot" dot={null} /><Modals /></>));
  await act(() => new Promise<void>((r) => { setTimeout(r, 0); })); // happy-dom's hashchange, on a timer: it would close a drawer opened before it
}
/** A stopped Desk as a phone has it: its topbar's Needs you, its screen, its drawer of Desks. */
async function stoppedDesk(): Promise<void> {
  ({ container, unmount } = await render(<><div id="tb">{stoppedDeskTopbar('pilot').right}</div><StoppedDesk name="pilot" /><DeskDrawer desk="pilot" dot={null} /></>));
}
const $ = <T extends HTMLElement = HTMLElement>(sel: string): T => container.querySelector<T>(sel)!;
const opts = () => [...container.querySelectorAll<HTMLButtonElement>('#headless-prompt .ask-opt:not(.ask-extra)')];
const extras = () => [...container.querySelectorAll<HTMLButtonElement>('#headless-prompt .ask-extra')];
/** Types into a React-controlled field (the native setter, so React sees the change). */
const type = (el: HTMLTextAreaElement, value: string): Promise<void> => fire(() => {
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')!.set!.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
});

beforeEach(() => {
  reqs = [];
  unmount = async () => {};
  vi.stubGlobal('fetch', (url: string, init: RequestInit = {}) => new Promise((res) => {
    reqs.push({ method: init.method ?? 'GET', url, body: init.body === undefined ? undefined : JSON.parse(String(init.body)), answered: false,
      answer: (status, body) => res({ ok: status < 400, status, json: async () => body }) });
  }));
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  localStorage.clear();
  clearToasts();
  store.seenDone = {};
});
afterEach(async () => {
  closeDeskDrawer(); // its registry outlives a test
  await unmount();
  vi.unstubAllGlobals();
});

describe('the pane made for a headless orchestrator', () => {
  it('findPane has it while it runs, never in the State\'s workspaces; stopped, it has none', () => {
    setAppState(withPilot());
    const f = findPane('hl:pilot')!;
    assert.equal(f.ws.label, 'Pilot');
    assert.deepEqual([f.pane.agent!.status, f.pane.agent!.completionSeq], ['blocked', 3]);
    assert.ok(!store.appState!.workspaces.some((w) => w.tabs.some((t) => t.panes.some((p) => p.paneId.startsWith('hl:')))));
    setAppState(withPilot((p) => { p.paneId = null; p.headless!.status = 'stopped'; }));
    assert.equal(findPane('hl:pilot'), null);
  });

  it('a done one seen on this phone shows idle, and stays seen when another pane is marked', () => {
    const s = withPilot((p) => { idle(p); p.headless!.status = 'done'; });
    s.workspaces[0].tabs[0].panes[0].agent!.status = 'done'; // p1
    s.workspaces[0].tabs[0].panes[0].agent!.completionSeq = 7;
    setAppState(s);
    markPaneSeen('hl:pilot');
    assert.equal(store.seenDone['hl:pilot'], 3);
    markPaneSeen('p1');
    assert.deepEqual(store.seenDone, { 'hl:pilot': 3, p1: 7 });
    assert.equal(shownStatus(findPane('hl:pilot')!.pane, store.seenDone), 'idle');
  });

  it('hl:<name> is its orchestrator, stopped too: a late link opens its Desk', () => {
    const s = withPilot((p) => { p.paneId = null; });
    assert.equal(orchestratorOfPane(s, 'hl:pilot')?.name, 'pilot');
    assert.deepEqual(resolveRoute('#/pane/hl%3Apilot', s, null), { kind: 'redirect', hash: '#/desk/pilot', replace: true });
  });

  it('is watched for its transcript only, whatever the mode', () => {
    assert.deepEqual(watchMessages('hl:pilot', 'terminal', true), [{ type: 'unwatch_pane' }, { type: 'watch_transcript', paneId: 'hl:pilot' }]);
  });
});

describe("a headless orchestrator's Desk", () => {
  it('is the chat alone: no terminal read, no toggle or keys, empty until its transcript has a line', async () => {
    await desk(withPilot((p) => { idle(p); p.headless!.outbox = []; })); // nothing sent either (its outbox)
    assert.deepEqual(reqs.map((q) => `${q.method} ${q.url}`), ['GET /api/panes/hl%3Apilot/transcript']);
    await answer('/transcript', { available: false });
    assert.equal($('#chat-log').textContent, 'No messages yet.');
    assert.ok(container.querySelector('#btn-view-toggle') === null && container.querySelector('#quickkey-row') === null, 'no terminal to toggle to, nor its keys');
    assert.ok($('#tb #btn-desks') && $('#tb #desk-title').textContent === 'Pilot', "the topbar: its square (its drawer of Desks), its name");
  });

  it("on a PC its header is the topbar: its state, then its usage, model and ⋮; under it only its warnings (its column in the sidebar has the rest)", async () => {
    const setWide = fakeMedia(WIDE_QUERY, true);
    const actions = { clear: () => {}, stop: () => {}, reload: () => {} };
    await desk(withPilot(), actions);
    assert.ok(container.querySelector('#tb .desk-switch') === null, 'no switcher: the sidebar lists the Desks');
    assert.equal($('#tb .desk-state').textContent, 'needs you');
    assert.ok(!$('#tb').textContent!.includes('pilot'), "not its name: the Desk's column has it");
    for (const id of ['#desk-usage', '#desk-model', '#btn-desk-menu']) assert.ok(container.querySelector(`#tb ${id}`), `${id} in the topbar`);
    assert.ok(container.querySelector('#tb #btn-settings') === null, "⚙ is the sidebar's");
    assert.ok($('#desk-status #desk-warnings') && container.querySelector('#desk-status .desk-row') === null, 'its bar: the warnings alone');
    await unmount();
    await desk(withPilot(idle), actions);
    assert.ok(container.querySelector('#desk-status') === null, 'no warnings: no bar');
    await setWide(false);
    assert.ok($('#desk-status .desk-row #btn-desk-menu') && $('#desk-status #desk-usage') && container.querySelector('#tb #btn-settings') === null
      && container.querySelector('#tb #btn-desk-menu') === null, "a phone: the tools on its bar, ⚙ in its drawer of Desks");
  });

  it('sends the composer to /api/orchestrators/:name/send', async () => {
    await desk(withPilot(idle));
    const ta = $<HTMLTextAreaElement>('#pane-input');
    await fire(() => { ta.value = 'hi'; });
    await fire(() => $('#btn-send-enter').click());
    assert.deepEqual(posts('send'), [{ text: 'hi' }]);
    await answer('POST /api/orchestrators/pilot/send', { ok: true });
    assert.equal(ta.value, '');
  });

  it('attaches picked images (thumbnails, removable), sends them with the text and clears them once sent', async () => {
    await desk(withPilot(idle));
    const pick = async (...names: string[]) => {
      const picker = $<HTMLInputElement>('#input-image-picker');
      Object.defineProperty(picker, 'files', { configurable: true, value: names.map((n) => new File(['x'], n, { type: n.endsWith('.txt') ? 'text/plain' : 'image/png' })) });
      await fire(() => picker.dispatchEvent(new Event('change', { bubbles: true })));
    };
    await pick('a.png', 'notes.txt', 'b.png');
    const thumbs = () => [...container.querySelectorAll<HTMLImageElement>('#input-images img')].map((i) => i.src);
    assert.deepEqual(thumbs(), ['data:image/jpeg;base64,a.png', 'data:image/jpeg;base64,b.png']);
    await fire(() => $('#input-images [aria-label="Remove image"]').click());
    assert.deepEqual(thumbs(), ['data:image/jpeg;base64,b.png']);
    await fire(() => $('#btn-send-enter').click()); // an image alone is a message
    await fire(() => $('#btn-send-enter').click()); // once
    assert.deepEqual(posts('send'), [{ text: '', images: [{ mediaType: 'image/jpeg', data: 'b.png' }] }]);
    await answer('POST /api/orchestrators/pilot/send', { ok: true });
    assert.ok(container.querySelector('#input-images') === null, 'thumbnails cleared');
    await pick('c.png');
    await fire(() => $('#btn-send-enter').click());
    await answer('POST /api/orchestrators/pilot/send', { error: { code: 'invalid_params', message: 'the images are over 1 MiB in all' } }, 400);
    assert.deepEqual(thumbs(), ['data:image/jpeg;base64,c.png']); // kept on a failure
    assert.deepEqual(getToasts().map((t) => t.body), ['the images are over 1 MiB in all']);
  });

  it('an image picked mid-send, ready in the same step as the send is answered, is the one left', async () => {
    await desk(withPilot(idle));
    const pick = async (name: string) => {
      const picker = $<HTMLInputElement>('#input-image-picker');
      Object.defineProperty(picker, 'files', { configurable: true, value: [new File(['x'], name, { type: 'image/png' })] });
      await fire(() => picker.dispatchEvent(new Event('change', { bubbles: true })));
    };
    await pick('a.png');
    await fire(() => $('#btn-send-enter').click());
    let ready!: () => void;
    scaled = new Promise((r) => { ready = r; });
    await pick('b.png'); // being scaled while a.png's send is on its way
    const send = reqs.find((q) => !q.answered && q.url.endsWith('/send'))!;
    send.answered = true;
    await act(async () => { // one render after the two: the send's answer first, then the image
      send.answer(200, { ok: true });
      await flush();
      ready();
      await flush();
    });
    scaled = Promise.resolve();
    assert.deepEqual([...container.querySelectorAll<HTMLImageElement>('#input-images img')].map((i) => i.src), ['data:image/jpeg;base64,b.png']);
  });

  it('opens an attached image and a sent one full screen; × still removes an attached one', async () => {
    await desk(withPilot(idle));
    const png = 'data:image/png;base64,iVBORw0KGgo=';
    await answer('/transcript', { ...transcript[0], items: [{ kind: 'user', text: '', images: [png], sidechain: false, ts: null }] });
    const picker = $<HTMLInputElement>('#input-image-picker');
    Object.defineProperty(picker, 'files', { configurable: true, value: [new File(['x'], 'a.png', { type: 'image/png' })] });
    await fire(() => picker.dispatchEvent(new Event('change', { bubbles: true })));
    const shown = () => [...container.querySelectorAll<HTMLImageElement>('.image-preview img')].map((i) => `${i.src} ${i.alt}`);
    await fire(() => $('#input-images [aria-label="View image"]').click());
    assert.deepEqual(shown(), ['data:image/jpeg;base64,a.png Attached image']);
    await fire(() => $('.image-preview-close').click());
    assert.deepEqual(shown(), []);
    await fire(() => $('#chat-log .chat-image').click()); // the tap lands on the image inside its button
    assert.deepEqual(shown(), [`${png} image`]);
    await fire(() => $('.image-preview img').click());
    assert.deepEqual(shown(), []);
    await fire(() => $('#input-images [aria-label="Remove image"]').click());
    assert.ok(container.querySelector('#input-images') === null);
  });

  it("a worker's name in a [yoicks] notice opens its thread (a phone's too); one its chat has none of opens its pane (herdr's name, from the State), or says why not", async () => {
    await desk(withPilot(idle)); // p3's agent is herdr's w-review (contract.gen.ts)
    location.hash = '#/desk/pilot';
    await answer('/transcript', { ...transcript[0], items: [{ kind: 'user', text: '[yoicks] w-review: working → done\n[yoicks] w-gone: working → done', sidechain: false, ts: null }] });
    const names = [...container.querySelectorAll<HTMLElement>('#chat-log .chat-notice-agent')];
    assert.deepEqual(names.map((b) => b.dataset.agent), ['w-review', 'w-gone']);
    await fire(() => names[0].click());
    assert.deepEqual([store.thread?.desk, store.thread?.key], ['pilot', 'w-review'], 'its thread (ui/Thread.tsx: thread.test)');
    await fire(() => names[1].click());
    assert.equal(store.thread?.key, 'w-gone', 'gone: its thread still, ended');
    closeThread();
    // a name no thread has (a to-do item's worker the chat never named): the agent
    await fire(() => openAgentNamed('w-review'));
    assert.equal(location.hash, '#/pane/p3');
    location.hash = '#/desk/pilot';
    await fire(() => openAgentNamed('w-gone'));
    assert.equal(location.hash, '#/desk/pilot');
    assert.deepEqual(getToasts().map((t) => t.body), ["w-gone isn't known yet, or is gone: try again in a moment."], 'p1, p6, p7 have no name yet');
    clearToasts();
    const named = withPilot(idle);
    for (const p of named.workspaces.flatMap((w) => w.tabs.flatMap((t) => t.panes))) if (p.agent) p.agent.herdrName ??= `w-${p.paneId}`;
    await fire(() => setAppState(named));
    await fire(() => openAgentNamed('w-gone'));
    assert.deepEqual(getToasts().map((t) => t.body), ['No running agent is named w-gone.'], 'every name known');
  });

  it('sends nothing while an image is still being scaled', async () => {
    await desk(withPilot(idle));
    let release = () => {};
    scaled = new Promise((r) => { release = r; });
    const picker = $<HTMLInputElement>('#input-image-picker');
    Object.defineProperty(picker, 'files', { configurable: true, value: [new File(['x'], 'a.png', { type: 'image/png' })] });
    await fire(() => picker.dispatchEvent(new Event('change', { bubbles: true })));
    await fire(() => { $<HTMLTextAreaElement>('#pane-input').value = 'see this'; });
    assert.equal($<HTMLButtonElement>('#btn-send-enter').disabled, true);
    await fire(() => $('#btn-send-enter').click());
    assert.deepEqual(posts('send'), []);
    await act(async () => { release(); await flush(); });
    scaled = Promise.resolve();
    assert.equal($<HTMLButtonElement>('#btn-send-enter').disabled, false);
    await fire(() => $('#btn-send-enter').click());
    assert.deepEqual(posts('send'), [{ text: 'see this', images: [{ mediaType: 'image/jpeg', data: 'a.png' }] }]);
  });

  it('counts its own question on Needs you, whose popover says where it is answered', async () => {
    const count = (): number => Number(/· (\d+)/.exec(container.querySelector('[data-action="needs"]')?.textContent ?? '')?.[1] ?? 0);
    await desk(withPilot((p) => { idle(p); p.todos = [{ id: 't1', text: 'log in', agent: null, url: null, due: null, createdAt: 0 }]; }));
    const without = count();
    await unmount();
    await desk(withPilot((p) => { p.todos = [{ id: 't1', text: 'log in', agent: null, url: null, due: null, createdAt: 0 }]; }));
    assert.equal(count(), without + 1, 'blocked on its question: one more');
    await fire(() => $('[data-action="needs"]').click());
    assert.equal($('[data-asks]').textContent, 'Pilot is waiting for your answer, below the chat.');
    await fire(() => setAppState(withPilot((p) => { idle(p); p.todos = [{ id: 't1', text: 'log in', agent: null, url: null, due: null, createdAt: 0 }]; })));
    assert.equal(container.querySelector('[data-asks]'), null, 'answered');
    assert.equal(count(), without);
  });

  it("answers its question with one POST per tap; a stale one says so and frees the options", async () => {
    await desk(withPilot());
    assert.equal($('#headless-prompt .chat-prompt-q').textContent, 'Which fruit?');
    assert.deepEqual(opts().map((b) => b.textContent), ['1applered', '2cherry']);
    await fire(() => opts()[1].click());
    await fire(() => opts()[1].click());
    assert.deepEqual(posts('answer'), [{ id: '1a2b3c4d', answers: { 'Which fruit?': 'cherry' } }]);
    await answer('POST /api/orchestrators/pilot/answer', { error: { code: 'stale_question', message: 'gone' } }, 409);
    assert.deepEqual(getToasts().map((t) => t.title), ['Question changed']);
    await fire(() => opts()[0].click());
    assert.equal(posts('answer').length, 2);
    await fire(() => setAppState(withPilot(idle)));
    assert.equal(container.querySelector('#headless-prompt'), null, 'answered: the State takes it away');
  });

  it('asks several questions in turn, a multiSelect one with checks, then sends them together', async () => {
    await desk(withPilot((p) => {
      const q = p.headless!.pending!.questions[0];
      p.headless!.pending!.questions = [{ ...q, multiSelect: true }, { question: 'Size?', header: 'Size', multiSelect: false, options: [{ label: 'S', description: '' }, { label: 'L', description: '' }] }];
    }));
    assert.match($('#headless-prompt .chat-prompt-head').textContent!, /Fruit \(1\/2\)/);
    assert.equal($<HTMLButtonElement>('#headless-prompt-next').disabled, true);
    await fire(() => opts()[1].click()); // cherry, then apple: sent in the options' order
    await fire(() => opts()[0].click());
    await fire(() => $('#headless-prompt-next').click());
    assert.equal($('#headless-prompt .chat-prompt-q').textContent, 'Size?');
    await fire(() => opts()[1].click());
    assert.deepEqual(posts('answer'), [{ id: '1a2b3c4d', answers: { 'Which fruit?': 'apple, cherry', 'Size?': 'L' } }]);
  });

  it("takes Enter in a question's own answer as its Next (Send on the last) on a PC; Shift+Enter, an IME's, a held one and a phone's don't", async () => {
    await desk(withPilot((p) => {
      const q = p.headless!.pending!.questions[0];
      p.headless!.pending!.questions = [q, { question: 'Size?', header: 'Size', multiSelect: false, options: [{ label: 'S', description: '' }] }];
    }));
    const field = () => $<HTMLTextAreaElement>('#headless-prompt-text');
    const enter = async (init: KeyboardEventInit = {}): Promise<boolean> => { // whether it kept the newline from going in
      const ev = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...init });
      await fire(() => field().dispatchEvent(ev));
      return ev.defaultPrevented;
    };
    const question = () => $('#headless-prompt .chat-prompt-q').textContent;
    await fire(() => $('#headless-prompt-own').click());
    await type(field(), 'a ripe one');
    assert.equal(await enter(), false, "a phone's return key: a newline");
    vi.stubGlobal('matchMedia', () => ({ matches: true })); // a PC
    assert.deepEqual([await enter({ shiftKey: true }), await enter({ isComposing: true })], [false, false], 'Shift+Enter, an IME confirming: as typed');
    assert.equal(await enter({ repeat: true }), true, 'held: no newline either');
    assert.equal(question(), 'Which fruit?', 'none of them moved on');
    assert.equal(await enter(), true);
    assert.equal(question(), 'Size?', 'Next: the second question');
    assert.deepEqual(posts('answer'), [], 'nothing sent before the last is answered');
    await fire(() => $('#headless-prompt-own').click());
    await enter(); // nothing typed: nothing
    assert.equal(question(), 'Size?');
    await type(field(), 'XL');
    await enter();
    assert.deepEqual(posts('answer'), [{ id: '1a2b3c4d', answers: { 'Which fruit?': 'a ripe one', 'Size?': 'XL' } }], 'Send: all of them');
  });

  it("types a question's own answer under its options: that question's alone, a multiSelect's with its checks", async () => {
    await desk(withPilot((p) => {
      const q = p.headless!.pending!.questions[0];
      p.headless!.pending!.questions = [q, { question: 'Size?', header: 'Size', multiSelect: true, options: [{ label: 'S', description: '' }, { label: 'L', description: '' }] },
        { question: 'When?', header: 'When', multiSelect: false, options: [{ label: 'now', description: '' }] }];
    }));
    // as Claude Code's TUI numbers them: the options, then Type something., then Chat about this
    assert.deepEqual(extras().map((b) => b.textContent), ['3Type something.', '4Chat about thisWrite about it below instead of answering']);
    assert.ok(container.querySelector('#headless-prompt-next') === null, 'a single choice needs no Next until typing');
    await fire(() => $('#headless-prompt-own').click());
    assert.equal($<HTMLButtonElement>('#headless-prompt-next').disabled, true, 'nothing typed yet');
    await type($<HTMLTextAreaElement>('#headless-prompt-text'), '  a ripe one  ');
    await fire(() => $('#headless-prompt-next').click());
    // the next question starts with its own empty field, closed
    assert.equal($('#headless-prompt .chat-prompt-q').textContent, 'Size?');
    assert.equal(container.querySelector('#headless-prompt-text'), null);
    assert.equal($('#headless-prompt-own').textContent, 'Type something');
    await fire(() => opts()[1].click());
    await fire(() => $('#headless-prompt-own').click());
    assert.equal($<HTMLTextAreaElement>('#headless-prompt-text').value, '');
    await type($<HTMLTextAreaElement>('#headless-prompt-text'), 'XL');
    await fire(() => $('#headless-prompt-next').click());
    await fire(() => opts()[0].click());
    assert.deepEqual(posts('answer'), [{ id: '1a2b3c4d', answers: { 'Which fruit?': 'a ripe one', 'Size?': 'L, XL', 'When?': 'now' } }]);
  });

  // a question put off: the State's headless.deferred (the open one moved there)
  const putOff = (p: OrchestratorView): void => { const q = p.headless!.pending!; idle(p); p.headless!.deferred = [q]; };
  const later = (id = '1a2b3c4d') => $(`[data-deferred="${id}"]`);
  const laterOpts = () => [...later().querySelectorAll<HTMLButtonElement>('.ask-opt')];
  const input = () => $<HTMLTextAreaElement>('#pane-input');

  it('puts its question off with Answer later: one POST, then it waits as a line above the composer, free again', async () => {
    await desk(withPilot());
    assert.equal(input().disabled, true, 'its question open: the composer is locked');
    await fire(() => $('#headless-prompt-later').click());
    await fire(() => $('#headless-prompt-later').click());
    assert.deepEqual(posts('answer'), [{ id: '1a2b3c4d', defer: true }], 'once');
    await answer('POST /api/orchestrators/pilot/answer', { ok: true });
    assert.ok(container.querySelector('#headless-prompt[data-minimized]') !== null, 'out of the way before the State says so');
    await fire(() => setAppState(withPilot(putOff)));
    assert.ok(container.querySelector('#headless-prompt') === null, 'no open question');
    assert.ok(later().hasAttribute('data-minimized'));
    assert.match(later().textContent!, /^⏳ Later: Which fruit\?/);
    assert.equal(input().disabled, false, 'the composer is free');
    assert.ok(container.querySelector('#composer-locked') === null);
    // a refusal (answered or withdrawn meanwhile) says so, and the panel is usable again
    await unmount();
    await desk(withPilot((p) => { p.headless!.pending!.id = 'q2'; }));
    await fire(() => $('#headless-prompt-later').click());
    await answer('POST /api/orchestrators/pilot/answer', { error: { code: 'stale_question', message: 'gone' } }, 409);
    assert.deepEqual(getToasts().map((t) => t.title), ['Question changed']);
    assert.ok(container.querySelector('#headless-prompt[data-minimized]') === null, 'still in full');
    assert.equal($<HTMLButtonElement>('#headless-prompt-later').disabled, false);
  });

  it('answers a question put off as an open one (the same POST), or dismisses it; it comes as its line, with no Chat about this', async () => {
    await desk(withPilot((p) => {
      p.headless!.pending!.questions.push({ question: 'Size?', header: 'Size', multiSelect: false, options: [{ label: 'S', description: '' }, { label: 'L', description: '' }] });
      putOff(p);
    }));
    assert.match(later().textContent!, /^⏳ Later: Which fruit\? \(\+1\)/);
    assert.equal(laterOpts().length, 0, 'as its line until tapped');
    await fire(() => later().querySelector<HTMLElement>('[data-action="question-expand"]')!.click());
    assert.match(later().querySelector('.chat-prompt-head')!.textContent!, /Later · Fruit \(1\/2\)/);
    assert.deepEqual(laterOpts().map((b) => b.textContent), ['1applered', '2cherry', '3Type something.', '✕DismissNo answer needed any more: the orchestrator is told']);
    // (its steps' radios have the ids Mantine gives each of them: none of the open question's)
    assert.ok(later().id === '' && later().querySelector('[id^="headless-prompt"]') === null, "no ids: they are the open question's");
    assert.equal(later().querySelectorAll('[data-action="question-steps"] input').length, 2, 'its steps, as an open one has');
    await fire(() => laterOpts()[1].click());
    await fire(() => later().querySelector<HTMLElement>('[data-action="question-own"]')!.click());
    await type(later().querySelector<HTMLTextAreaElement>('textarea')!, 'XL');
    await fire(() => later().querySelector<HTMLElement>('[data-action="question-next"]')!.click());
    assert.deepEqual(posts('answer'), [{ id: '1a2b3c4d', answers: { 'Which fruit?': 'cherry', 'Size?': 'XL' } }]);
    // refused (another question came first: the bridge would leave it behind that one): it stays as it is, to send again
    await answer('POST /api/orchestrators/pilot/answer', { error: { code: 'question_pending', message: 'a question waits for its answer' } }, 409);
    assert.deepEqual(getToasts().map((t) => [t.title, t.body]), [['Answer failed', 'a question waits for its answer']]);
    assert.match(later().querySelector('.chat-prompt-head')!.textContent!, /Later · Size \(2\/2\)/, 'where it was');
    assert.equal(later().querySelector<HTMLTextAreaElement>('textarea')!.value, 'XL', 'what was typed kept');
    await fire(() => later().querySelector<HTMLElement>('[data-action="question-next"]')!.click());
    assert.deepEqual(posts('answer')[1], { id: '1a2b3c4d', answers: { 'Which fruit?': 'cherry', 'Size?': 'XL' } }, 'sent again as it was');
    await answer('POST /api/orchestrators/pilot/answer', { error: { code: 'question_pending', message: 'a question waits for its answer' } }, 409);
    clearToasts();
    // Dismiss asks first: it can't be taken back (and stands where Chat about this did, were the question put off under the finger)
    await fire(() => later().querySelector<HTMLElement>('[data-action="question-dismiss"]')!.click());
    assert.match(document.body.textContent!, /Dismiss this question\?/);
    await fire(() => document.querySelector<HTMLElement>('#cf-cancel')!.click());
    assert.equal(posts('answer').length, 2, 'cancelled: nothing sent');
    await fire(() => later().querySelector<HTMLElement>('[data-action="question-dismiss"]')!.click());
    await fire(() => document.querySelector<HTMLElement>('#cf-ok')!.click());
    assert.deepEqual(posts('answer').slice(2), [{ id: '1a2b3c4d', dismiss: true }]);
    await answer('POST /api/orchestrators/pilot/answer', { ok: true });
    await fire(() => setAppState(withPilot(idle)));
    assert.ok(container.querySelector('[data-deferred]') === null, 'the State takes it away');
  });

  it('keeps the panel as it is when the bridge puts its question off under the finger; what Chat about this had goes to the composer', async () => {
    const two = (p: OrchestratorView): void => {
      p.headless!.pending!.questions.push({ question: 'Size?', header: 'Size', multiSelect: false, options: [{ label: 'S', description: '' }, { label: 'L', description: '' }] });
    };
    await desk(withPilot(two));
    const panel = $('#headless-prompt');
    await fire(() => opts()[1].click()); // cherry: on to 2/2
    await fire(() => $('#headless-prompt-chat').click());
    await type($<HTMLTextAreaElement>('#headless-prompt-chat-text'), 'how big is L?');
    await fire(() => setAppState(withPilot((p) => { two(p); putOff(p); }))); // a wake-up waited behind it for a minute
    assert.ok(later() === panel, 'the same element, in full');
    assert.match(later().querySelector('.chat-prompt-head')!.textContent!, /Later · Size \(2\/2\)/, 'where it was');
    assert.deepEqual(laterOpts().map((b) => b.textContent), ['1S', '2L', '3Type something.', '✕DismissNo answer needed any more: the orchestrator is told']);
    assert.deepEqual([input().disabled, input().value], [false, 'how big is L?'], 'written about it and unsent: in the composer, free again');
    assert.ok(document.activeElement === input(), 'the typing goes on there');
    await fire(() => laterOpts()[1].click());
    assert.deepEqual(posts('answer'), [{ id: '1a2b3c4d', answers: { 'Which fruit?': 'cherry', 'Size?': 'L' } }], 'the answer so far, with the rest');
  });

  it("leaves a message about the question that is on its way as it is put off: not copied to the composer, the panel free again; failing then, it is kept", async () => {
    await desk(withPilot());
    await fire(() => $('#headless-prompt-chat').click());
    await type($<HTMLTextAreaElement>('#headless-prompt-chat-text'), 'why cherry?');
    await fire(() => $('#headless-prompt-chat-send').click());
    await fire(() => setAppState(withPilot(putOff))); // put off before the send's answer
    assert.equal(input().value, '', 'on its way: not a draft');
    await fire(() => laterOpts()[0].click()); // still on its way: the panel takes no tap (its failure would free a newer answer's guard)
    assert.deepEqual([laterOpts()[0].disabled, posts('answer').length], [true, 0]);
    await answer('POST /api/orchestrators/pilot/send', { ok: true });
    assert.deepEqual([posts('send').length, input().value], [1, '']);
    assert.equal(laterOpts()[0].disabled, false, 'it takes taps again: the question stays');
    await fire(() => laterOpts()[0].click());
    assert.deepEqual(posts('answer'), [{ id: '1a2b3c4d', answers: { 'Which fruit?': 'apple' } }]);
    await unmount();
    await desk(withPilot((p) => { p.headless!.pending!.id = 'q3'; }));
    await fire(() => $('#headless-prompt-chat').click());
    await type($<HTMLTextAreaElement>('#headless-prompt-chat-text'), 'and apple?');
    await fire(() => $('#headless-prompt-chat-send').click());
    await fire(() => setAppState(withPilot((p) => { p.headless!.pending!.id = 'q3'; putOff(p); })));
    await answer('POST /api/orchestrators/pilot/send', { error: { code: 'write_failed', message: 'no' } }, 502);
    assert.equal(input().value, 'and apple?', 'not sent after all: kept');
  });

  it('holds a question put off as its line while another is open, and counts it on Needs you', async () => {
    const both = (p: OrchestratorView): void => {
      p.headless!.deferred = [{ id: 'old1', questions: [{ question: 'Deploy\nnow?', header: 'Deploy', multiSelect: false, options: [{ label: 'yes', description: '' }] }] }];
    };
    await desk(withPilot(both));
    // one box, column-reverse (it scrolls from its end): the open one first in the DOM, last on screen
    assert.ok($('#headless-prompt').parentElement === $('[data-questions]') && later('old1').parentElement === $('[data-questions]'));
    assert.ok($('#headless-prompt').compareDocumentPosition(later('old1')) & Node.DOCUMENT_POSITION_FOLLOWING, 'above the open one on screen');
    assert.match(later('old1').textContent!, /^⏳ Later: Deploy now\?$/);
    assert.equal(later('old1').querySelector<HTMLButtonElement>('[data-action="question-expand"]')!.disabled, true, 'the open one first');
    assert.deepEqual(opts().map((b) => b.textContent), ['1applered', '2cherry'], "the open question's options alone");
    assert.equal(input().disabled, true);
    // the open one answered: the other can be opened
    await fire(() => setAppState(withPilot((p) => { both(p); idle(p); p.headless!.deferred = [{ id: 'old1', questions: pilot().headless!.pending!.questions }]; })));
    assert.equal(later('old1').querySelector<HTMLButtonElement>('[data-action="question-expand"]')!.disabled, false);
    const count = (): number => Number(/· (\d+)/.exec(container.querySelector('[data-action="needs"]')?.textContent ?? '')?.[1] ?? 0);
    const one = count();
    await fire(() => $('[data-action="needs"]').click());
    assert.equal($('[data-put-off]').textContent, 'A question waits for your answer later, below the chat.');
    assert.ok(container.querySelector('[data-asks]') === null, 'nothing open');
    await fire(() => setAppState(withPilot(idle)));
    assert.equal(count(), one - 1, 'it counted');
  });

  describe('several questions: back to an earlier one', () => {
    const three = (p: OrchestratorView): void => {
      const q = p.headless!.pending!.questions[0];
      p.headless!.pending!.questions = [q, { question: 'Size?', header: 'Size', multiSelect: true, options: [{ label: 'S', description: '' }, { label: 'L', description: '' }] },
        { question: 'When?', header: 'When', multiSelect: false, options: [{ label: 'now', description: '' }, { label: 'later', description: '' }] }];
    };
    const steps = () => [...container.querySelectorAll<HTMLInputElement>('#headless-prompt-steps input')];
    // each step: its header, whether it has an answer, whether it can be gone to; and the one on show
    const shown = (): string => steps().map((s) => `${s.checked ? '>' : ''}${s.labels![0].textContent}${s.disabled ? ' (off)' : ''}`).join(' | ');
    const question = () => $('#headless-prompt .chat-prompt-q').textContent;
    const pressed = () => opts().map((b) => b.getAttribute('aria-pressed') === 'true');
    const back = () => $<HTMLButtonElement>('#headless-prompt-back');
    const next = () => $<HTMLButtonElement>('#headless-prompt-next');
    // which of Back and Next show, and whether each can be pressed: none where it has nothing to do
    const nav = (): string => ['back', 'next'].map((id) => container.querySelector<HTMLButtonElement>(`#headless-prompt-${id}`))
      .map((b) => (b ? `${b.textContent}${b.disabled ? ' (off)' : ''}` : '-')).join(' | ');
    const own = () => $<HTMLTextAreaElement>('#headless-prompt-text');

    it('a single question has no steps and no Back', async () => {
      await desk(withPilot());
      assert.ok(container.querySelector('#headless-prompt-steps') === null && container.querySelector('#headless-prompt-back') === null);
    });

    it('a single question whose tap was not sent shows as not answered again: it has no Send to try it with', async () => {
      await desk(withPilot());
      await fire(() => opts()[1].click());
      assert.deepEqual(pressed(), [false, true], 'on its way: the tapped one');
      await answer('POST /api/orchestrators/pilot/answer', { error: { code: 'internal', message: 'boom' } }, 500);
      assert.deepEqual([getToasts().map((t) => t.title), pressed(), nav()], [['Answer failed'], [false, false], '- | -']);
      await fire(() => opts()[1].click());
      assert.equal(posts('answer').length, 2, 'another tap sends it');
      await answer('POST /api/orchestrators/pilot/answer', { error: { code: 'internal', message: 'boom' } }, 500);
      // the same for a tap made with Type something. open; what was typed there is kept
      await fire(() => $('#headless-prompt-own').click());
      await type(own(), 'a ripe one');
      await fire(() => opts()[0].click());
      assert.equal(posts('answer').length, 3);
      await answer('POST /api/orchestrators/pilot/answer', { error: { code: 'internal', message: 'boom' } }, 500);
      assert.deepEqual([pressed(), nav()], [[false, false], '- | -']);
      await fire(() => $('#headless-prompt-own').click());
      assert.deepEqual([own().value, nav()], ['a ripe one', '- | Send'], 'a typed answer has its Send');
      await fire(() => next().click());
      await answer('POST /api/orchestrators/pilot/answer', { error: { code: 'internal', message: 'boom' } }, 500);
      assert.deepEqual([own().value, nav()], ['a ripe one', '- | Send'], 'and stays for it');
    });

    it('Back and the steps show each question as it was left, a typed answer too; a changed one is what is sent, all at the end', async () => {
      await desk(withPilot(three));
      assert.deepEqual([$('#headless-prompt-steps').getAttribute('role'), $('#headless-prompt-steps').getAttribute('aria-label')], ['radiogroup', 'Questions']);
      assert.equal(shown(), '>Fruit | Size (off) | When (off)', 'no step past a question without an answer');
      assert.deepEqual(steps().map((s) => s.labels![0].querySelector('[title]')!.getAttribute('title')), ['Fruit', 'Size', 'When'], 'a header cut short is whole in its title');
      assert.equal(nav(), '- | -', 'the first question, a tap away from its answer: neither');
      await fire(() => $('#headless-prompt-own').click());
      assert.equal(nav(), '- | Next (off)');
      await type(own(), 'a ripe one');
      assert.equal(shown(), '>✓ answered: Fruit | Size | When (off)', 'what is typed is its answer');
      await fire(() => next().click());
      assert.deepEqual([question(), nav()], ['Size?', '← Back | Next (off)']);
      await fire(() => opts()[1].click()); // L
      await fire(() => $('#headless-prompt-own').click());
      await type(own(), 'XL');
      await fire(() => back().click());
      assert.equal(nav(), '- | Next', 'an answered one is left by Next');
      assert.deepEqual([question(), own().value, $('#headless-prompt-own').getAttribute('aria-pressed')], ['Which fruit?', 'a ripe one', 'true']);
      assert.ok(document.activeElement !== own(), "found open, its field doesn't take the focus (a phone's keyboard)");
      assert.equal(shown(), '>✓ answered: Fruit | ✓ answered: Size | When');
      await fire(() => opts()[1].click()); // cherry instead: on to the next
      assert.deepEqual([question(), pressed(), own().value], ['Size?', [false, true], 'XL'], 'as it was left');
      await fire(() => steps()[0].click());
      assert.deepEqual([question(), pressed()], ['Which fruit?', [false, true]], 'the tapped option shows');
      assert.ok(container.querySelector('#headless-prompt-text') === null, 'its typed answer gave way to it');
      await fire(() => next().click()); // left as it is
      await fire(() => next().click());
      assert.deepEqual([question(), nav()], ['When?', '← Back | -'], 'the last one: a tap on its option sends');
      assert.deepEqual(posts('answer'), [], 'nothing sent before the last one has its answer');
      await fire(() => opts()[0].click());
      assert.deepEqual(posts('answer'), [{ id: '1a2b3c4d', answers: { 'Which fruit?': 'cherry', 'Size?': 'L, XL', 'When?': 'now' } }]);
      assert.ok(steps().every((s) => s.disabled), 'on its way: nothing to change');
      assert.equal(nav(), '← Back (off) | Send (off)');
    });

    it('an answer taken back closes the steps after it; a Send that failed keeps the answers for another', async () => {
      await desk(withPilot(three));
      await fire(() => opts()[0].click()); // apple
      await fire(() => opts()[0].click()); // S
      await fire(() => next().click());
      await fire(() => opts()[1].click()); // later: sent
      await answer('POST /api/orchestrators/pilot/answer', { error: { code: 'internal', message: 'boom' } }, 500);
      assert.deepEqual(getToasts().map((t) => t.title), ['Answer failed']);
      assert.deepEqual([question(), pressed(), shown()], ['When?', [false, true], '✓ answered: Fruit | ✓ answered: Size | >✓ answered: When'], 'as they were');
      await fire(() => steps()[1].click());
      await fire(() => opts()[0].click()); // S unchecked: no answer
      assert.equal(shown(), '✓ answered: Fruit | >Size | ✓ answered: When (off)');
      assert.equal(next().disabled, true);
      await fire(() => opts()[1].click()); // L
      await fire(() => next().click());
      await fire(() => next().click()); // Send, the last one's answer as it was
      assert.deepEqual(posts('answer').at(-1), { id: '1a2b3c4d', answers: { 'Which fruit?': 'apple', 'Size?': 'L', 'When?': 'later' } });
    });

    it('Chat about this sends the answers the questions have now, a later one too; an option without a label is off, no answer', async () => {
      await desk(withPilot((p) => { three(p); for (const q of p.headless!.pending!.questions.slice(1)) q.options[0].label = ''; }));
      await fire(() => opts()[0].click()); // apple
      await fire(() => opts()[0].click()); // a check without a label: off, no part of the answer
      assert.deepEqual([opts()[0].disabled, pressed(), next().disabled], [true, [false, false], true]);
      await fire(() => opts()[1].click()); // L
      await fire(() => back().click());
      await fire(() => opts()[1].click()); // cherry instead: on to Size
      await fire(() => steps()[0].click());
      await fire(() => $('#headless-prompt-chat').click());
      await type($<HTMLTextAreaElement>('#headless-prompt-chat-text'), 'why?');
      await fire(() => $('#headless-prompt-chat-send').click());
      assert.deepEqual(posts('send'), [{ text: 'why?', question: '1a2b3c4d', answers: { 'Which fruit?': 'cherry', 'Size?': 'L' } }]);
      await answer('POST /api/orchestrators/pilot/send', { error: { code: 'internal', message: 'boom' } }, 500); // the panel is free again
      await fire(() => steps()[2].click());
      await fire(() => opts()[0].click()); // the one without a label
      assert.deepEqual([question(), nav(), posts('answer')], ['When?', '← Back | -', []], 'nothing to send for it');
    });

    it('the focus, when it was in the panel, is on the step shown as the question changes: a keyboard goes on from there', async () => {
      await desk(withPilot(three));
      const current = () => steps().find((s) => s.checked)!;
      await fire(() => { opts()[0].focus(); opts()[0].click(); }); // Enter on apple: its button goes with the question
      assert.ok(document.activeElement === current() && current() === steps()[1], 'on the second step');
      await fire(() => { back().focus(); back().click(); });
      assert.ok(nav() === '- | Next' && document.activeElement === steps()[0], 'no Back on the first');
      await fire(() => { next().focus(); next().click(); });
      assert.ok(document.activeElement === steps()[1], 'Next is off until the second has an answer');
      await fire(() => { opts()[0].focus(); opts()[0].click(); }); // S, a check: nothing moves
      assert.ok(document.activeElement === opts()[0]);
      await fire(() => { next().focus(); next().click(); }); // the third has no answer: no Send yet
      assert.ok(document.activeElement === steps()[2]);
      await fire(() => { back().focus(); back().click(); }); // Back stays on, but under the options: out of view at the panel's top
      assert.ok(!back().disabled && document.activeElement === steps()[1]);
      await fire(() => { steps()[1].blur(); back().click(); }); // the focus elsewhere (a tap): none taken
      assert.ok(question() === 'Which fruit?' && !$('#headless-prompt').contains(document.activeElement));
    });
  });

  it('minimizes its questions to one line above the composer and back as they were; kept while open, a new question comes in full', async () => {
    const three = (p: OrchestratorView): void => {
      const q = p.headless!.pending!.questions[0];
      p.headless!.pending!.questions = [q, { question: 'Size?', header: 'Size', multiSelect: false, options: [{ label: 'S', description: '' }, { label: 'L', description: '' }] },
        { question: 'When?', header: 'When', multiSelect: false, options: [{ label: 'now', description: '' }] }];
    };
    await desk(withPilot(three));
    const panel = $('#headless-prompt');
    await fire(() => opts()[1].click()); // cherry: on to 2/3
    await fire(() => $('#headless-prompt-minimize').click());
    assert.ok(container.querySelector('#headless-prompt[data-minimized]') !== null, 'minimized');
    assert.equal(opts().length, 0, 'no options shown');
    assert.match($('#headless-prompt-expand').textContent!, /^⏳ Questions \(3\) — tap to answer/);
    assert.ok(container.querySelector('#pane-input') !== null, 'the composer below it');
    await fire(() => $('#headless-prompt-expand').click());
    assert.ok($('#headless-prompt') === panel, 'the same element: no second flash');
    assert.match($('#headless-prompt .chat-prompt-head').textContent!, /Size \(2\/3\)/, 'where it was');
    await fire(() => opts()[1].click()); // L
    await fire(() => $('#headless-prompt-minimize').click());
    await unmount();
    await desk(withPilot(three)); // the Desk again, the same question open
    assert.ok(container.querySelector('#headless-prompt[data-minimized]') !== null, 'still minimized');
    await fire(() => setAppState(withPilot((p) => { three(p); p.headless!.pending!.id = 'q2'; })));
    assert.ok(container.querySelector('#headless-prompt[data-minimized]') === null, 'a new question comes in full');
    await fire(() => opts()[0].click());
    await fire(() => opts()[0].click());
    await fire(() => opts()[0].click());
    assert.deepEqual(posts('answer'), [{ id: 'q2', answers: { 'Which fruit?': 'apple', 'Size?': 'S', 'When?': 'now' } }], 'one per question, then together');
  });

  describe('its composer, while its question is open', () => {
    const input = () => $<HTMLTextAreaElement>('#pane-input');
    const key = draftKey('hl:pilot', 'pilot');
    const enter = (): Promise<void> => fire(() => {
      vi.stubGlobal('matchMedia', () => ({ matches: true })); // a PC: Enter sends
      input().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });

    it('the race: Enter pressed the moment a question comes sends nothing; the draft is kept, and goes once the question is gone', async () => {
      await desk(withPilot(idle));
      await type(input(), 'and run the tests');
      await fire(() => setAppState(withPilot())); // the question comes…
      await enter(); // …as Enter is pressed
      await fire(() => $('#btn-send-enter').click());
      assert.deepEqual(posts('send'), []);
      assert.deepEqual([input().disabled, input().value, $<HTMLButtonElement>('#btn-send-enter').disabled], [true, 'and run the tests', true]);
      assert.equal($('#composer-locked').textContent!.trim(), 'Answer the question above, press Chat about this to write about it, or Answer later to go on without it.');
      await fire(() => setAppState(withPilot(idle))); // answered
      assert.ok(container.querySelector('#composer-locked') === null, 'unlocked');
      await enter();
      assert.deepEqual(posts('send'), [{ text: 'and run the tests' }]);
    });

    it("one sent before the State shows the question is refused by the bridge (409): kept, and it says why", async () => {
      await desk(withPilot(idle));
      await type(input(), 'hello');
      await fire(() => $('#btn-send-enter').click());
      await answer('POST /api/orchestrators/pilot/send', { error: { code: 'question_pending', message: 'a question waits' } }, 409);
      assert.equal(input().value, 'hello');
      assert.deepEqual(getToasts().map((t) => t.title), ['Not sent: a question came first']);
      await fire(() => setAppState(withPilot()));
      assert.deepEqual([input().disabled, input().value, getDraft(key)], [true, 'hello', 'hello']);
    });

    describe('Chat about this', () => {
      const field = () => $<HTMLTextAreaElement>('#headless-prompt-chat-text');
      const chat = (): Promise<void> => fire(() => $('#headless-prompt-chat').click());
      const send = (): Promise<void> => fire(() => $('#headless-prompt-chat-send').click());
      const key_ = (k: string, init: KeyboardEventInit = {}): Promise<void> => fire(() => {
        field().dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...init }));
      });
      const thumbs = (): number => container.querySelectorAll('#input-images [aria-label="View image"]').length;

      it("opens a field of its own under the question, the composer's draft and images as they were; its message names the question, with the panel's answers so far", async () => {
        setDraft(key, 'my draft');
        await desk(withPilot(idle));
        const picker = $<HTMLInputElement>('#input-image-picker');
        Object.defineProperty(picker, 'files', { configurable: true, value: [new File(['x'], 'a.png', { type: 'image/png' })] });
        await fire(() => picker.dispatchEvent(new Event('change', { bubbles: true })));
        await fire(() => setAppState(withPilot((p) => {
          const q = p.headless!.pending!.questions[0];
          p.headless!.pending!.questions = [q, { question: 'Size?', header: 'Size', multiSelect: false, options: [{ label: 'S', description: '' }] }];
        })));
        const untouched = (why: string): void => assert.deepEqual([input().disabled, input().value, getDraft(key), thumbs()], [true, 'my draft', 'my draft', 1], why);
        untouched('locked by the question');
        await fire(() => opts()[1].click()); // cherry: answered so far
        assert.ok(container.querySelector('#headless-prompt-chat-text') === null, 'no field until asked for');
        await chat();
        assert.ok(document.activeElement === field(), 'its own field, focused');
        assert.ok($('#headless-prompt').contains(field()), 'in the question panel');
        assert.deepEqual([field().value, field().placeholder, $('#headless-prompt-chat').getAttribute('aria-pressed')], ['', 'Write about the question…', 'true']);
        assert.equal($<HTMLButtonElement>('#headless-prompt-chat-send').disabled, true, 'nothing written yet');
        untouched('opening it');
        await type(field(), '  why S?  ');
        untouched('typing in it');
        assert.deepEqual([posts('answer'), posts('send')], [[], []], 'nothing declined until it is sent');
        await send();
        assert.deepEqual(posts('send'), [{ text: 'why S?', question: '1a2b3c4d', answers: { 'Which fruit?': 'cherry' } }]);
        assert.deepEqual([field().disabled, $<HTMLButtonElement>('#headless-prompt-chat-send').disabled], [true, true], 'on its way: once');
        await send();
        assert.equal(posts('send').length, 1);
        await answer('POST /api/orchestrators/pilot/send', { ok: true });
        untouched('sent');
        await fire(() => setAppState(withPilot(idle))); // the bridge declined the question
        assert.deepEqual([input().disabled, input().value, getDraft(key), thumbs()], [false, 'my draft', 'my draft', 1], 'the draft as it was, to go on with');
      });

      it("Enter in it sends on a PC (not Shift+Enter, an IME's, a held one or a phone's); Escape, or the option again, closes it with what was written kept", async () => {
        await desk(withPilot());
        await chat();
        await type(field(), 'why?');
        await key_('Enter');
        assert.deepEqual(posts('send'), [], "a phone's return key: a newline");
        vi.stubGlobal('matchMedia', () => ({ matches: true })); // a PC
        await key_('Enter', { shiftKey: true });
        await key_('Enter', { isComposing: true });
        await key_('Enter', { repeat: true });
        assert.deepEqual(posts('send'), []);
        await key_('Escape', { isComposing: true }); // an IME's own Escape
        assert.ok(container.querySelector('#headless-prompt-chat-text') !== null, 'still open');
        await key_('Escape');
        assert.ok(container.querySelector('#headless-prompt-chat-text') === null, 'closed');
        assert.ok(document.activeElement === $('#headless-prompt-chat'), 'the focus back on its option');
        assert.equal($('#headless-prompt-chat').getAttribute('aria-pressed'), 'false');
        await chat();
        assert.equal(field().value, 'why?', 'what was written is still there');
        await chat(); // the option again: closed
        assert.ok(container.querySelector('#headless-prompt-chat-text') === null);
        await chat();
        await key_('Enter');
        assert.deepEqual(posts('send'), [{ text: 'why?', question: '1a2b3c4d' }]);
        // Type something.'s field closes the same ways, a single choice's too
        await unmount();
        await desk(withPilot());
        const own = (): Promise<void> => fire(() => $('#headless-prompt-own').click());
        await own();
        await type($<HTMLTextAreaElement>('#headless-prompt-text'), 'a ripe one');
        await fire(() => $('#headless-prompt-text').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
        assert.ok(container.querySelector('#headless-prompt-text') === null && document.activeElement === $('#headless-prompt-own'));
        assert.equal($('#headless-prompt-own').getAttribute('aria-pressed'), 'false');
        await own();
        assert.deepEqual([$<HTMLTextAreaElement>('#headless-prompt-text').value, $('#headless-prompt-own').getAttribute('aria-pressed')], ['a ripe one', 'true']);
        await own(); // the option again
        assert.ok(container.querySelector('#headless-prompt-text') === null && container.querySelector('#headless-prompt-next') === null);
      });

      it("the question gone while an agent's drawer covers its Desk: what was written is in the Desk's composer, after its draft, and stays as it is typed on", async () => {
        setDraft(key, 'my draft');
        await desk(withPilot());
        await chat();
        await type(field(), 'half written');
        const drawer = await render(<Pane paneId="p1" desk={false} name="" />); // its own composer, over the Desk's
        noStorage();
        await fire(() => setAppState(withPilot(idle)));
        assert.equal(input().value, 'my draft\n\nhalf written');
        await drawer.unmount();
        vi.unstubAllGlobals();
        await type(input(), `${input().value}, and more`);
        assert.equal(getDraft(key), 'my draft\n\nhalf written, and more');
      });

      it('a failed send leaves it in the field, to send again', async () => {
        await desk(withPilot());
        await chat();
        await type(field(), 'why?');
        await send();
        await answer('POST /api/orchestrators/pilot/send', { error: { code: 'x', message: 'down' } }, 500);
        assert.deepEqual(getToasts().map((t) => t.title), ['Send failed']);
        assert.deepEqual([field().value, field().disabled, getDraft(key)], ['why?', false, '']);
        await send();
        assert.equal(posts('send').length, 2);
      });

      it('written and not sent as the question goes, or the Desk is left: after the draft, never in its place; cancelled or sent, not', async () => {
        setDraft(key, 'my draft');
        await desk(withPilot());
        await chat();
        await type(field(), 'half written');
        await fire(() => setAppState(withPilot(idle))); // answered elsewhere while writing about it
        assert.deepEqual([input().value, getDraft(key)], ['my draft\n\nhalf written', 'my draft\n\nhalf written']);
        // the Desk left
        setDraft(key, 'my draft');
        await unmount();
        await desk(withPilot());
        await chat();
        await type(field(), 'half written');
        await unmount();
        assert.equal(getDraft(key), 'my draft\n\nhalf written');
        // on its way as the Desk is left: only once it fails
        setDraft(key, 'my draft');
        await desk(withPilot());
        await chat();
        await type(field(), 'on its way');
        await send();
        await unmount();
        unmount = async () => {};
        assert.equal(getDraft(key), 'my draft');
        await answer('POST /api/orchestrators/pilot/send', { error: { code: 'x', message: 'down' } }, 500);
        assert.equal(getDraft(key), 'my draft\n\non its way');
        // sent, the question going before the send answers: the draft alone
        setDraft(key, 'my draft');
        await desk(withPilot());
        await chat();
        await type(field(), 'about it');
        await send();
        await fire(() => setAppState(withPilot(idle)));
        await answer('POST /api/orchestrators/pilot/send', { ok: true });
        assert.deepEqual([input().value, getDraft(key)], ['my draft', 'my draft']);
        // closed (Escape) before the question went: dropped with it
        await fire(() => setAppState(withPilot((p) => { p.headless!.pending!.id = 'q2'; })));
        await chat();
        await type(field(), 'never mind');
        await key_('Escape');
        await fire(() => setAppState(withPilot(idle)));
        assert.deepEqual([input().value, getDraft(key)], ['my draft', 'my draft']);
      });

      it('keeps a draft where storage keeps nothing (full, or a private window): what was written goes after what the field has', async () => {
        await desk(withPilot(idle));
        noStorage();
        await type(input(), 'my draft');
        assert.equal(getDraft(key), '', 'not kept');
        await fire(() => setAppState(withPilot()));
        await chat();
        assert.equal(input().value, 'my draft');
        await type(field(), 'half written');
        await fire(() => setAppState(withPilot(idle)));
        assert.equal(input().value, 'my draft\n\nhalf written');
      });
    });
  });

  it('has ■ on the typing bubble of its chat while it works', async () => {
    await desk(withPilot((p) => { idle(p); p.headless!.status = 'working'; }));
    await fire(() => $('#btn-desk-interrupt').click());
    assert.deepEqual(posts('interrupt'), [{}]);
  });

  describe('■ brings the message it gives back (the one just sent) into the composer again', () => {
    const input = () => $<HTMLTextAreaElement>('#pane-input');
    const key = draftKey('hl:pilot', 'pilot');
    const working = (p: OrchestratorView): void => { idle(p); p.headless!.status = 'working'; };
    const interrupt = async (restore?: unknown): Promise<void> => {
      await fire(() => $('#btn-desk-interrupt').click());
      await answer('POST /api/orchestrators/pilot/interrupt', { ok: true, ...(restore ? { restore } : {}) });
    };

    it('into an empty composer, focused to edit; with nothing given back it stays as it is', async () => {
      await desk(withPilot(working));
      await interrupt({ text: 'deploy it' });
      assert.deepEqual([input().value, getDraft(key)], ['deploy it', 'deploy it']);
      assert.ok(document.activeElement === input(), 'focused');
      assert.deepEqual([input().selectionStart, input().selectionEnd], [9, 9], 'the caret at its end');
      assert.deepEqual(getToasts(), [], 'the field shows it: no toast');
      await interrupt(); // a turn yoicks began, or one that had ended
      assert.deepEqual([input().value, getDraft(key)], ['deploy it', 'deploy it']);
    });

    it("a thread's reply shown in the chat too: its worker's quote, and its Also line kept, so sent again it goes as it went", async () => {
      await desk(withPilot(working));
      const quote = '> Agent: w-a — fix it (pane p3, done)';
      await interrupt({ text: `${quote}\n\n${alsoLine}\n\nmerge it` });
      assert.deepEqual([getQuote(key), input().value], [quote, `${alsoLine}\n\nmerge it`]);
      await fire(() => $('#btn-send-enter').click());
      assert.deepEqual(posts('send'), [{ text: `${quote}\n\n${alsoLine}\n\nmerge it` }]);
    });

    it('after a draft, never in its place, and says so', async () => {
      await desk(withPilot(working));
      await type(input(), 'my draft');
      await interrupt({ text: 'deploy it' });
      assert.deepEqual([input().value, getDraft(key)], ['my draft\n\ndeploy it', 'my draft\n\ndeploy it']);
      assert.deepEqual(getToasts().map((t) => t.title), ['Your message is back']);
    });

    it('a message still on its way is no draft: once sent it goes from the composer, and the one given back is what is left', async () => {
      await desk(withPilot(working));
      await type(input(), 'second');
      await fire(() => $('#btn-send-enter').click()); // on its way (an image's upload takes a while)
      await interrupt({ text: 'first' }); // answered before it
      assert.equal(input().value, 'second\n\nfirst');
      assert.deepEqual(getToasts(), [], 'no draft was there');
      input().setSelectionRange(10, 10); // the user is at it already: in "first", after "fi"
      await answer('POST /api/orchestrators/pilot/send', { ok: true });
      assert.deepEqual([input().value, getDraft(key)], ['first', 'first'], 'sent: never sent again');
      assert.deepEqual([input().selectionStart, input().selectionEnd], [2, 2], 'the caret where it was in what is left');
      await fire(() => $('#btn-send-enter').click());
      assert.deepEqual(posts('send'), [{ text: 'second' }, { text: 'first' }]);
    });

    it('a message on its way that then fails stays, before the one given back: nothing is lost', async () => {
      await desk(withPilot(working));
      await type(input(), 'second');
      await fire(() => $('#btn-send-enter').click());
      await interrupt({ text: 'first' });
      await answer('POST /api/orchestrators/pilot/send', { error: { code: 'error', message: 'offline' } }, 502);
      assert.deepEqual([input().value, getDraft(key)], ['second\n\nfirst', 'second\n\nfirst']);
      assert.deepEqual(getToasts().map((t) => t.title), ['Send failed']);
    });

    it('the two sent together while the first is still on its way: each send takes what it sent, and nothing is left', async () => {
      await desk(withPilot(working));
      await type(input(), 'second');
      await fire(() => $('#btn-send-enter').click());
      await interrupt({ text: 'first' });
      await fire(() => $('#btn-send-enter').click()); // the field as it is now, before the first is answered
      assert.deepEqual(posts('send'), [{ text: 'second' }, { text: 'second\n\nfirst' }]);
      await answer('POST /api/orchestrators/pilot/send', { ok: true });
      assert.equal(input().value, 'second\n\nfirst', "the newer send's, until it is answered");
      await answer('POST /api/orchestrators/pilot/send', { ok: true });
      assert.deepEqual([input().value, getDraft(key)], ['', '']);
    });

    it('a Desk left and opened again while the message is on its way: once sent, it goes from the new composer too', async () => {
      await desk(withPilot(working));
      await type(input(), 'second');
      await fire(() => $('#btn-send-enter').click());
      await fire(() => $('#btn-desk-interrupt').click());
      await unmount();
      await answer('POST /api/orchestrators/pilot/interrupt', { ok: true, restore: { text: 'first' } });
      await desk(withPilot(working));
      assert.equal(input().value, 'second\n\nfirst');
      await answer('POST /api/orchestrators/pilot/send', { ok: true });
      assert.deepEqual([input().value, getDraft(key)], ['first', 'first']);
    });

    it("its quote is the composer's again; beside another quote it stays in the text, as it was sent", async () => {
      await desk(withPilot(working));
      await interrupt({ text: '> Replying to your message: The PR is ready\n\nmerge it' });
      assert.equal($('#composer-quote').dataset.quoteOf, 'you');
      assert.deepEqual([input().value, getQuote(key)], ['merge it', '> Replying to your message: The PR is ready']);
      await interrupt({ text: '> To-do: review it (id t1)\n\nwhich one?' });
      assert.equal(getQuote(key), '> Replying to your message: The PR is ready', 'the quote on show stays');
      assert.equal(input().value, 'merge it\n\n> To-do: review it (id t1)\n\nwhich one?');
    });

    it('its images are attached again, after those there, as many as fit', async () => {
      await desk(withPilot(working));
      const img = (data: string) => ({ mediaType: 'image/jpeg', data });
      const thumbs = () => [...container.querySelectorAll<HTMLImageElement>('#input-images img')].map((i) => i.src);
      await interrupt({ text: '', images: [img('a'), img('b')] });
      assert.deepEqual(thumbs(), ['data:image/jpeg;base64,a', 'data:image/jpeg;base64,b']);
      assert.deepEqual([input().value, getDraft(key)], ['', '']);
      await interrupt({ text: 'look', images: [img('c'), img('d'), img('e')] });
      assert.deepEqual(thumbs().map((s) => s.slice(-1)), ['a', 'b', 'c', 'd']);
      assert.deepEqual(getToasts().map((t) => t.title), ['Not every image was added']);
    });

    it('two messages coming back before the composer is drawn again both keep their images', async () => {
      await desk(withPilot(working));
      await fire(() => { $('#btn-desk-interrupt').click(); $('#btn-desk-interrupt').click(); });
      const open = reqs.filter((q) => !q.answered && q.url.endsWith('/interrupt'));
      for (const r of open) r.answered = true;
      await act(async () => { // both answers in one step: one render after the two
        open[0].answer(200, { ok: true, restore: { text: '', images: [{ mediaType: 'image/jpeg', data: 'a' }] } });
        open[1].answer(200, { ok: true, restore: { text: '', images: [{ mediaType: 'image/jpeg', data: 'b' }] } });
        await flush();
      });
      assert.deepEqual([...container.querySelectorAll<HTMLImageElement>('#input-images img')].map((i) => i.src.slice(-1)), ['a', 'b']);
    });

    it('a Desk left before the answer keeps it as its draft, after the one it had', async () => {
      await desk(withPilot(working));
      await type(input(), 'my draft');
      await fire(() => $('#btn-desk-interrupt').click());
      await unmount();
      unmount = async () => {};
      await answer('POST /api/orchestrators/pilot/interrupt', { ok: true, restore: { text: 'deploy it' } });
      assert.equal(getDraft(key), 'my draft\n\ndeploy it');
    });
  });

  it("compacts from its ⋮ between turns, with a focus if given; a refusal stays in the dialog", async () => {
    let cleared = 0, reloaded = 0;
    await desk(withPilot(idle), { clear: () => { cleared++; }, stop: () => {}, reload: () => { reloaded++; } });
    const menu = () => fire(() => $('#btn-desk-menu').click());
    const item = (id: string) => document.querySelector<HTMLButtonElement>(`#hm-${id}`)!;
    await menu();
    // its conversation alone (its settings are in Settings), after a phone's Topics…; the recorded one runs on rules from
    // before a save: Reload rules
    assert.equal(document.querySelector('.mantine-Menu-label')!.textContent, 'Conversation');
    assert.deepEqual([...document.querySelectorAll('[id^=hm-]')].map((e) => e.textContent), ['Topics…', 'Compact…', 'Reload rulesrules changed', 'Clear (fresh session)…', 'Stop…']);
    await fire(() => item('reload').click());
    assert.equal(reloaded, 1);
    await menu();
    await fire(() => item('clear').click());
    assert.equal(cleared, 1);
    await menu();
    await fire(() => item('compact').click());
    const focus = document.querySelector<HTMLInputElement>('#cp-focus')!;
    await fire(() => { focus.value = '  the open PRs  '; });
    await fire(() => document.querySelector<HTMLElement>('#cp-ok')!.click());
    assert.deepEqual(posts('compact'), [{ focus: 'the open PRs' }]);
    await answer('POST /api/orchestrators/pilot/compact', { error: { code: 'busy', message: 'it is working: compact once its turn has ended' } }, 409);
    assert.equal(document.querySelector('#cp-error')!.textContent, 'it is working: compact once its turn has ended');
    await fire(() => document.querySelector<HTMLElement>('#cp-ok')!.click());
    await answer('POST /api/orchestrators/pilot/compact', { ok: true });
    assert.ok(document.querySelector('#cp-focus') === null, 'closed once sent');
    await unmount();
    for (const status of ['working', 'blocked'] as const) {
      await desk(withPilot((p) => { idle(p); p.headless!.status = status; }), { clear: () => {}, stop: () => {}, reload: () => {} });
      await menu();
      assert.ok(item('compact').disabled && item('compact').textContent === 'Compact…after this turn', status);
      assert.ok(item('reload').disabled && item('reload').textContent === 'Reload rulesafter this turn', status);
      await fire(() => item('compact').click());
      assert.ok(document.querySelector('#cp-focus') === null, `no dialog while ${status}`);
      await unmount();
    }
    // no actions (a stopped Desk's bar): no ⋮ at all, so no Compact hint either
    await desk(withPilot((p) => { idle(p); p.headless!.usage!.contextPct = 90; }));
    assert.ok(container.querySelector('#btn-desk-menu') === null && container.querySelector('#desk-status [data-hint]') === null);
  });

  it('suggests a Compact once the context is 70% full (a dot on ⋮, the context on its item), and never runs one', async () => {
    const hint = () => container.querySelector<HTMLElement>('#desk-status [data-hint]');
    await desk(withPilot(idle), { clear: () => {}, stop: () => {}, reload: () => {} });
    assert.ok(hint() === null);
    assert.equal($('#desk-usage .high'), null);
    assert.equal($('#btn-desk-menu').getAttribute('aria-label'), 'Orchestrator actions');
    await unmount();
    await desk(withPilot((p) => { idle(p); p.headless!.usage!.contextPct = 71.4; }), { clear: () => {}, stop: () => {}, reload: () => {} });
    assert.ok(hint() !== null && hint()!.contains($('#btn-desk-menu')));
    assert.equal($('#btn-desk-menu').getAttribute('aria-label'), 'Orchestrator actions (ctx 71%: Compact suggested)');
    assert.equal($('#desk-usage .high').textContent, ' · ctx 71%');
    await fire(() => $('#btn-desk-menu').click());
    assert.equal(document.querySelector('#hm-compact')!.textContent, 'Compact…ctx 71%');
    assert.deepEqual(posts('compact'), []);
  });

  it('says on its typing bubble that it compacts, ■ there too; where one cut, or failed, is a divider in its chat, with what its State says', async () => {
    const bubble = () => container.querySelector('#chat-log [data-typing]');
    const dividers = () => [...container.querySelectorAll<HTMLElement>('#chat-log .chat-compaction')].map((d) => `${d.dataset.compaction}: ${d.textContent}`);
    const onState = (s: AppState): void => { setAppState(s); paneViewOnState(); }; // App.tsx's, on each State
    // `figures`: its State's compactions, once Claude Code has said the context one left (b0: an old one, its context after unknown)
    const compact = (c: Partial<NonNullable<OrchestratorView['headless']>['compact']>, status: 'idle' | 'working' = 'idle', figures = false) =>
      withPilot((p) => {
        idle(p);
        p.headless!.status = status;
        p.headless!.compact = { state: 'done', from: null, to: null, error: '', ...c };
        p.headless!.compactions = figures ? [{ id: 'b0', from: 80, to: null }, { id: 'b2', from: 64.2, to: 12.5 }] : [];
      });
    await desk(compact({ state: 'running', from: 64 }, 'working'));
    assert.equal(bubble()!.textContent, 'compacting…'); assert.ok(bubble()!.querySelector('#btn-desk-interrupt[aria-label="Interrupt"] svg'), '■');
    assert.equal($('#screen-pane > [role="status"]').textContent, 'The orchestrator is compacting its conversation.');
    const line = (text: string, id?: string) => ({ kind: 'user', text, ...(id && { id }), sidechain: false, ts: null });
    await answer('/transcript', { ...transcript[0], items: [line('[yoicks] compaction failed: Not enough messages to compact.', 'b1'), line('hello'),
      line('[yoicks] compacted automatically', 'b0'), line('[yoicks] compacted', 'b2'), line('[yoicks] compacted the list, as asked')] });
    assert.deepEqual(dividers(), ['failed: Compaction failed: Not enough messages to compact.', 'done: Compacted automatically', 'done: Compacted']);
    await fire(() => onState(compact({ from: 64, to: 12.5 }, 'idle', true)));
    assert.ok(bubble() === null);
    assert.deepEqual(dividers(), ['failed: Compaction failed: Not enough messages to compact.', 'done: Compacted automatically', 'done: Compacted · context 64% → 13%']);
    assert.ok(container.querySelector('#desk-activity') === null, 'nothing over the composer');
    await fire(() => onState(compact({ from: 64, to: 12.5 }, 'working', true))); // the next turn: its own
    assert.equal(bubble()!.textContent, 'thinking…'); assert.ok(bubble()!.querySelector('#btn-desk-interrupt[aria-label="Interrupt"] svg'), '■');
    assert.equal(dividers().length, 3);
  });

  it('shows its model and switches it, but not mid-turn; none without a list', async () => {
    await desk(withPilot()); // blocked: its turn runs
    const select = () => $<HTMLSelectElement>('#desk-model');
    assert.deepEqual([...select().options].map((o) => `${o.value}:${o.text}`), ['opus:Opus 5.5', 'sonnet:Sonnet 5.5']);
    assert.equal(select().value, 'sonnet');
    assert.equal(select().disabled, true);
    await unmount();
    await desk(withPilot(idle));
    assert.equal(select().disabled, false);
    const change = (v: string) => fire(() => { select().value = v; select().dispatchEvent(new Event('change', { bubbles: true })); });
    await change('opus');
    assert.deepEqual(posts('model'), [{ model: 'opus' }]);
    await answer('POST /api/orchestrators/pilot/model', { error: { code: 'busy', message: 'it is working: change the model once its turn has ended' } }, 409);
    assert.deepEqual(getToasts().map((t) => `${t.title}: ${t.body}`), ['Model not changed: it is working: change the model once its turn has ended']);
    await change('opus');
    await answer('POST /api/orchestrators/pilot/model', { error: { code: 'model_pending', message: "Claude Code hasn't answered within 10s" } }, 504);
    assert.equal(getToasts().at(-1)!.title, 'Model change pending');
    await unmount();
    await desk(withPilot((p) => { idle(p); p.headless!.model = p.headless!.activeModel = 'claude-gone-1'; })); // saved, no longer listed
    assert.deepEqual([...select().options].map((o) => o.value), ['claude-gone-1', 'opus', 'sonnet']);
    assert.equal(select().value, 'claude-gone-1');
    await unmount();
    await desk(withPilot((p) => { idle(p); p.headless!.models = []; }));
    assert.ok(container.querySelector('#desk-model') === null);
  });

  it('shows the model in effect: with none chosen, a session resumed on Fable shows Fable; not said yet, the choice or …', async () => {
    const select = () => $<HTMLSelectElement>('#desk-model');
    await desk(withPilot((p) => {
      idle(p);
      p.headless!.model = '';
      p.headless!.activeModel = 'claude-fable-5-2';
      p.headless!.models.push({ value: 'claude-fable-5-2[1m]', displayName: 'Fable', description: 'Fable 5.2 · Most capable', resolvedModel: 'claude-fable-5-2' },
        { value: 'fable', displayName: 'Fable 5.2', description: 'For your toughest challenges', resolvedModel: 'claude-fable-5-2' });
    }));
    assert.equal(`${select().value}:${select().selectedOptions[0].text}`, 'claude-fable-5-2[1m]:Fable');
    await fire(() => { select().value = 'opus'; select().dispatchEvent(new Event('change', { bubbles: true })); });
    assert.deepEqual(posts('model'), [{ model: 'opus' }]);
    await unmount();
    await desk(withPilot((p) => { idle(p); p.headless!.activeModel = ''; }));
    assert.equal(select().value, 'sonnet');
    await unmount();
    await desk(withPilot((p) => { idle(p); p.headless!.model = p.headless!.activeModel = ''; }));
    assert.equal(`${select().value}:${select().selectedOptions[0].text}:${select().selectedOptions[0].disabled}`, ':…:true');
  });

  it('shows its usage (old limits dimmed, the missing left out) and its warnings with what they offer', async () => {
    let cleared = 0;
    await desk(withPilot((p) => {
      p.headless!.warnings.push({ kind: 'version', message: 'Claude Code 9.9.9 is not verified', since: Date.now(), actions: [] });
    }), { clear: () => { cleared++; }, stop: () => {} });
    assert.deepEqual([...container.querySelectorAll('#desk-usage span')].map((e) => `${e.textContent}|${e.classList.contains('stale') ? 'stale' : ''}`), ['5h 35%|stale', ' · fable 47%|stale', ' · ctx 13%|']);
    const rows = [...container.querySelectorAll<HTMLElement>('.desk-warning')];
    assert.deepEqual(rows.map((r) => `${r.dataset.kind}:${[...r.querySelectorAll<HTMLElement>('button')].map((b) => b.dataset.action).join(',')}`),
      ['silent:interrupt,clear', 'unknown_event:', 'version:']);
    await fire(() => rows[0].querySelector<HTMLElement>('[data-action=clear]')!.click());
    assert.equal(cleared, 1);
  });

  it("opens when each limit resets from its usage, a button, and counts down at each minute's start with no State push", async () => {
    const T = new Date(2026, 0, 15, 9, 0).getTime(); // local time, as the clock times are; the limits read at T, the page opened 30 s on
    vi.useFakeTimers({ now: T + 30_000, toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    try {
      setAppState(withPilot((p) => {
        idle(p);
        p.headless!.usage = { fiveHour: { utilization: 0.42, resetsAt: T + (2 * 60 + 13) * 60_000 }, sevenDay: { utilization: 0.34, resetsAt: T + (3 * 24 + 4) * 3_600_000 },
          scoped: null, contextPct: 23, at: T };
      }));
      location.hash = '#/desk/pilot';
      store.view.activePaneId = 'hl:pilot';
      store.view.deskMode = true;
      ({ container, unmount } = await render(<Pane paneId="hl:pilot" desk={true} name="pilot" />));
      await settle(0);
      const btn = $('[data-action=usage]');
      const rows = () => [...container.querySelectorAll('[data-usage-resets] [data-limit]')].map((r) => [...r.children].map((c) => c.textContent).join(' '));
      assert.equal(btn.tagName, 'BUTTON'); // a keyboard's Tab reaches it, Enter or Space opens it
      assert.equal($('#desk-usage').textContent, '5h 42% · 7d 34% · ctx 23%'); // the figures as they were: no time in them
      assert.deepEqual([btn.getAttribute('aria-expanded'), rows()], ['false', []]);

      await fire(() => { btn.focus(); btn.click(); }); // as a keyboard does: Tab to it, then Enter
      await settle(0);
      assert.equal(btn.getAttribute('aria-expanded'), 'true');
      assert.deepEqual(rows(), ['5h 42% resets in 2h13m · today 11:13', '7d 34% resets in 3d4h · 1/18 13:00']);
      assert.ok(document.activeElement === $('[data-usage-resets]'), 'the focus is in the popover');
      await settle(29_999);
      assert.deepEqual(rows(), ['5h 42% resets in 2h13m · today 11:13', '7d 34% resets in 3d4h · 1/18 13:00']);
      await settle(1);
      assert.deepEqual(rows(), ['5h 42% resets in 2h12m · today 11:13', '7d 34% resets in 3d3h · 1/18 13:00']);
      await settle((2 * 60 + 12) * 60_000);
      assert.deepEqual(rows(), ['5h 42% has reset (today 11:13)', '7d 34% resets in 3d1h · 1/18 13:00']);

      // Escape closes it, the focus back on the figures; so does a tap outside
      await fire(() => $('[data-usage-resets]').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
      await settle(0);
      assert.deepEqual([btn.getAttribute('aria-expanded'), rows()], ['false', []]);
      assert.ok(document.activeElement === btn, 'the focus is back on the figures');
      await fire(() => btn.click());
      await settle(0);
      assert.equal(rows().length, 2);
      await fire(() => document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })));
      await settle(0);
      assert.deepEqual([btn.getAttribute('aria-expanded'), rows()], ['false', []]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('has no popover while no limit is known: the context alone', async () => {
    await desk(withPilot((p) => { idle(p); p.headless!.usage = { fiveHour: null, sevenDay: null, scoped: null, contextPct: 23, at: 0 }; }));
    assert.equal($('#desk-usage').textContent, 'ctx 23%');
    assert.equal(container.querySelector('[data-action=usage]'), null);
  });
});

describe('replying on a Desk, and asking about a to-do item', () => {
  const input = () => $<HTMLTextAreaElement>('#pane-input');
  const key = draftKey('hl:pilot', 'pilot');
  const said = { kind: 'assistant' as const, text: 'The **PR** is ready:\nhttps://github.com/o/r/pull/7', sidechain: false, ts: null };
  const mine = { kind: 'user' as const, text: 'deploy it', sidechain: false, ts: null };
  const chat = (items: unknown[]): Promise<void> => answer('/transcript', { ...transcript[0], items });
  // a PC's right click (Mantine's Menu.ContextMenu); its menu in #modal-root (the chat's own root)
  const menu = (el: Element): Promise<void> => fire(() => { el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 5, clientY: 5 })); });
  const pick = (action: string): Promise<void> => fire(() => document.querySelector<HTMLElement>(`#modal-root [data-action="${action}"]`)!.click());
  const items = () => [...document.querySelectorAll<HTMLElement>('#modal-root [data-action]')].map((e) => e.dataset.action);
  const todo = { id: 't1', text: 'merge PR #7', agent: 'w-review', url: 'https://github.com/o/r/pull/7', due: null, createdAt: 0 };
  beforeEach(() => {
    document.body.insertAdjacentHTML('beforeend', '<div id="modal-root"></div>');
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: q === DESKTOP_QUERY })); // a PC, but where a test says a phone
  });
  afterEach(() => { document.querySelector('#modal-root')?.remove(); });

  it("on a phone a long press is the OS's (its text selection), and a tap opens the menu; not on a link, nor a tap ending a selection", async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: false }));
    await desk(withPilot(idle));
    await chat([said]);
    const msg = $('#chat-log .chat-assistant');
    assert.equal(msg.getAttribute('style'), null, 'no user-select: none, no -webkit-touch-callout: none');
    const ev = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
    await fire(() => { msg.dispatchEvent(ev); }); // Android's long press
    assert.deepEqual([ev.defaultPrevented, items()], [false, []], "the OS's: selecting words, its own Copy");
    // `select`: a selection made between its touchstart and its click (a long press's); else a tap drops any
    const tap = (el: Element, { held = 0, select = false } = {}): Promise<void> => fire(() => {
      const down = new Event('touchstart', { bubbles: true });
      el.dispatchEvent(down);
      if (select) getSelection()!.selectAllChildren(msg.querySelector('.chat-md')!);
      else getSelection()!.removeAllRanges(); // what a tap does to a selection, maybe before its click
      const click = new MouseEvent('click', { bubbles: true, cancelable: true, clientX: 20, clientY: 30 });
      Object.defineProperty(click, 'timeStamp', { value: down.timeStamp + held });
      el.dispatchEvent(click);
    });
    await tap(msg, { held: 600 });
    assert.deepEqual(items(), [], 'a held press is no tap');
    await tap(msg, { select: true });
    assert.deepEqual(items(), [], 'a press that selected words');
    getSelection()!.removeAllRanges();
    const link = $('#chat-log .chat-assistant a');
    link.addEventListener('click', (e) => { e.preventDefault(); }); // no navigation in happy-dom (it would fetch the URL)
    await tap(link);
    assert.deepEqual(items(), [], 'a link opens itself');
    getSelection()!.selectAllChildren(msg.querySelector('.chat-md')!);
    await tap(msg);
    assert.deepEqual(items(), [], 'only ends the selection');
    await tap(msg);
    assert.deepEqual(items(), ['reply', 'todo', 'copy']);
    const at = document.querySelector<HTMLElement>('#modal-root [role="menu"]')!.style;
    assert.deepEqual([at.left, Math.abs(parseFloat(at.top) - 30)], ['20px', 8], 'where it was tapped (its offset from the point)');
    // a tap with it open only closes it (its click-outside, a touchstart on the document)
    await tap(msg);
    await act(() => new Promise<void>((r) => { setTimeout(r, 300); })); // past its closing transition
    assert.deepEqual(items(), [], 'closed, not opened again');
    await tap(msg);
    await pick('reply');
    assert.equal(getQuote(key), '> Replying to your message: The PR is ready: https://github.com/o/r/pull/7');
  });

  it("on a phone a tap on a code block shows its Copy (no menu of the message), which copies it; a touch elsewhere hides it", async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: false }));
    const copied: string[] = [];
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText: async (t: string) => { copied.push(t); } } });
    await desk(withPilot(idle));
    await chat([{ ...said, text: 'Run it:\n\n```sh\ngh pr merge 7\n```' }]);
    const tap = (el: Element): Promise<void> => fire(() => {
      el.dispatchEvent(new Event('pointerdown', { bubbles: true }));
      el.dispatchEvent(new Event('touchstart', { bubbles: true }));
      el.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    const copy = $('#chat-log .chat-assistant .chat-code-copy');
    assert.equal(copy.dataset.shown, undefined, 'hidden until then');
    await tap($('#chat-log .chat-assistant .chat-code code'));
    assert.deepEqual([copy.dataset.shown, items()], ['true', []], 'shown, and no menu over it');
    await tap(copy);
    assert.deepEqual([copied, items(), copy.getAttribute('aria-label')], [['gh pr merge 7'], [], 'Copied']);
    await tap($('#chat-log .chat-assistant .chat-p'));
    assert.deepEqual([copy.dataset.shown, items()], [undefined, ['reply', 'todo', 'copy']], "hidden; the message's own words open its menu");
  });

  it("on a PC a click on a code block leaves its Copy to the hover, as ↩", async () => {
    await desk(withPilot(idle));
    await chat([{ ...said, text: 'Run it:\n\n```sh\ngh pr merge 7\n```' }]);
    await fire(() => $('#chat-log .chat-assistant .chat-code code').click());
    assert.equal($('#chat-log .chat-assistant .chat-code-copy').dataset.shown, undefined);
  });

  it("Reply on a message quotes it above the composer, focused, and sends the quote first; the ↩ beside one too; ✕ drops it", async () => {
    await desk(withPilot(idle));
    await chat([said, mine]);
    await menu($('#chat-log .chat-assistant'));
    await pick('reply');
    assert.equal($('#composer-quote').dataset.quoteOf, 'you');
    assert.equal($('#composer-quote').textContent, 'Replying to the orchestratorThe PR is ready: https://github.com/o/r/pull/7');
    assert.ok(document.activeElement === input(), 'focused, to type at once');
    await type(input(), 'merge it');
    await fire(() => $('#btn-send-enter').click());
    assert.deepEqual(posts('send'), [{ text: '> Replying to your message: The PR is ready: https://github.com/o/r/pull/7\n\nmerge it' }]);
    await answer('POST /api/orchestrators/pilot/send', { ok: true });
    assert.ok(container.querySelector('#composer-quote') === null && getQuote(key) === '', 'sent: gone');
    await fire(() => $('#chat-log .chat-user [aria-label="Reply"]').click()); // the user's own, from its ↩
    assert.equal($('#composer-quote').dataset.quoteOf, 'me');
    assert.equal(getQuote(key), '> Replying to my message: deploy it');
    await fire(() => $('#composer-quote [aria-label="Cancel the reply"]').click());
    assert.ok(container.querySelector('#composer-quote') === null && getQuote(key) === '', 'dropped');
  });

  it("a [yoicks] notice has no Reply: no ↩, its menu Copy only", async () => {
    await desk(withPilot(idle));
    await chat([{ kind: 'user', text: '[yoicks] w-a: working → done', sidechain: false, ts: null }, said]);
    const notice = $('#chat-log .chat-notice');
    assert.ok(notice.querySelector('.chat-reply') === null, 'no ↩');
    assert.ok(container.querySelector('#chat-log .chat-assistant .chat-reply') !== null, "the Desk's own message keeps its ↩");
    await menu(notice);
    assert.deepEqual([...document.querySelectorAll<HTMLElement>('#modal-root [data-action]')].map((e) => e.dataset.action), ['copy']);
  });

  it('drops a sent quote also where storage keeps nothing (full, or a private window)', async () => {
    await desk(withPilot(idle));
    await chat([said]);
    noStorage();
    await fire(() => $('#chat-log .chat-assistant [aria-label="Reply"]').click());
    assert.equal($('#composer-quote').dataset.quoteOf, 'you');
    await type(input(), 'merge it');
    await fire(() => $('#btn-send-enter').click());
    await answer('POST /api/orchestrators/pilot/send', { ok: true });
    assert.ok(container.querySelector('#composer-quote') === null, 'not sent again with the next message');
  });

  it('Copy copies its words; on a link (or with its text selected) the menu is the browser\'s', async () => {
    const copied: string[] = [];
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText: async (t: string) => { copied.push(t); } } });
    await desk(withPilot(idle));
    await chat([said]);
    await menu($('#chat-log .chat-assistant'));
    await pick('copy');
    await flush();
    assert.deepEqual(copied, [said.text]);
    assert.deepEqual(getToasts().map((t) => t.title), ['Copied']);
    const link = $('#chat-log .chat-assistant a');
    await fire(() => { link.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 2 })); });
    const ev = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
    await fire(() => { link.dispatchEvent(ev); });
    assert.equal(ev.defaultPrevented, false, "the browser's menu: open, copy the link");
    assert.equal($('#chat-log .chat-assistant').hasAttribute('data-expanded'), false, 'no menu of ours');
  });

  it('draws a reply with what it quotes on top; a tap scrolls to that message and marks it, or says it is not shown', async () => {
    const scrolled: Element[] = [];
    vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(function (this: Element) { scrolled.push(this); });
    await desk(withPilot(idle));
    await chat([said, mine, { kind: 'user', text: `${quoteLine('you', said.text)}\n\nmerge it`, sidechain: false, ts: null },
      { kind: 'user', text: '> Replying to your message: long gone\n\nand?', sidechain: false, ts: null }]);
    const [, reply, lost] = [...container.querySelectorAll<HTMLElement>('#chat-log .chat-user')];
    assert.equal(reply.querySelector('.chat-quote-ref')!.textContent, 'OrchestratorThe PR is ready: https://github.com/o/r/pull/7');
    assert.equal(reply.querySelector('.chat-md')!.textContent, 'merge it');
    assert.equal(reply.dataset.quote, '> Replying to my message: merge it', 'a reply to it quotes its words, not its quote');
    await fire(() => reply.querySelector<HTMLElement>('.chat-quote-ref')!.click());
    const original = $('#chat-log .chat-assistant');
    assert.ok(scrolled.length === 1 && scrolled[0] === original, 'scrolled to the original');
    assert.equal(original.dataset.flash, '');
    await fire(() => lost.querySelector<HTMLElement>('.chat-quote-ref')!.click());
    assert.equal(scrolled.length, 1);
    assert.deepEqual(getToasts().map((t) => t.title), ['Not in this chat']);
    vi.restoreAllMocks();
  });

  it("Add to to-do on an orchestrator's message sends its line at once, the composer as it is; the user's own has none", async () => {
    setDraft(key, 'my draft');
    await desk(withPilot(idle));
    await chat([said, mine]);
    await menu($('#chat-log .chat-user'));
    assert.deepEqual(items(), ['reply', 'copy'], "the user's own message: no Add to to-do");
    await menu($('#chat-log .chat-assistant'));
    await pick('todo');
    assert.deepEqual(posts('send'), [{ text: '> Add to to-do: The PR is ready: https://github.com/o/r/pull/7' }]);
    await answer('POST /api/orchestrators/pilot/send', { ok: true });
    assert.deepEqual(getToasts().map((t) => t.title), ['Sent']);
    assert.deepEqual([input().value, getQuote(key)], ['my draft', ''], 'the draft stays; no quote in the composer');
  });

  it("■ gives an Add to to-do back to the composer, where Send sends its line alone", async () => {
    await desk(withPilot((p) => { idle(p); p.headless!.status = 'working'; }));
    await fire(() => $('#btn-desk-interrupt').click());
    const line = quoteLine('add', said.text);
    await answer('POST /api/orchestrators/pilot/interrupt', { ok: true, restore: { text: line } });
    assert.deepEqual([getQuote(key), input().value, $('#composer-quote').dataset.quoteOf], [line, '', 'add']);
    await fire(() => $('#btn-send-enter').click());
    assert.deepEqual(posts('send'), [{ text: line }]);
  });

  it("an Add to to-do shows the message on top of its bubble, a tap scrolls to it; refused while its question is open", async () => {
    const scrolled: Element[] = [];
    vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(function (this: Element) { scrolled.push(this); });
    await desk(withPilot()); // blocked on its question
    await chat([said, { kind: 'user', text: quoteLine('add', said.text), sidechain: false, ts: null }]);
    const added = $('#chat-log .chat-user');
    assert.equal(added.querySelector('.chat-quote-ref')!.textContent, 'Add to to-doThe PR is ready: https://github.com/o/r/pull/7');
    await fire(() => added.querySelector<HTMLElement>('.chat-quote-ref')!.click());
    assert.ok(scrolled.length === 1 && scrolled[0] === $('#chat-log .chat-assistant'), 'scrolled to the original');
    vi.restoreAllMocks();
    await menu($('#chat-log .chat-assistant'));
    await pick('todo');
    assert.deepEqual(posts('send'), [], 'not sent');
    assert.deepEqual(getToasts().map((t) => t.title), ['Answer the question first']);
  });

  it('keeps the quote with the draft (stored: a reload too); while its question is open: shown with the locked draft, not sent with what is written about the question, no new one', async () => {
    setDraft(key, 'my draft');
    setQuote(key, quoteLine('you', 'earlier words'));
    await desk(withPilot()); // blocked on its question
    await chat([said]);
    const kept = (): unknown[] => [$('#composer-quote').dataset.quoteOf, input().value, getQuote(key)];
    assert.deepEqual([...kept(), input().disabled], ['you', 'my draft', '> Replying to your message: earlier words', true]);
    await fire(() => $('#headless-prompt-chat').click());
    await menu($('#chat-log .chat-assistant'));
    await pick('reply');
    assert.deepEqual(getToasts().map((t) => t.title), ['Answer the question first']);
    await type($<HTMLTextAreaElement>('#headless-prompt-chat-text'), 'why?');
    await fire(() => $('#headless-prompt-chat-send').click());
    assert.deepEqual(posts('send'), [{ text: 'why?', question: '1a2b3c4d' }]);
    await answer('POST /api/orchestrators/pilot/send', { ok: true });
    await fire(() => setAppState(withPilot(idle)));
    assert.deepEqual(kept(), ['you', 'my draft', '> Replying to your message: earlier words'], 'as they were');
  });

  it('a Reply or an Ask is set beside what is typed, never in its place', async () => {
    await desk(withPilot((p) => { idle(p); p.todos = [todo]; }));
    await chat([said]);
    await type(input(), 'half a thought');
    await fire(() => $('#chat-log .chat-assistant [aria-label="Reply"]').click());
    assert.deepEqual([$('#composer-quote').dataset.quoteOf, input().value, getDraft(key)], ['you', 'half a thought', 'half a thought']);
    await fire(() => $('[data-action="needs"]').click());
    await fire(() => $('[data-todo="t1"]').click());
    await fire(() => $('[data-action="todo-ask"]').click());
    assert.deepEqual([$('#composer-quote').dataset.quoteOf, input().value, getDraft(key)], ['todo', 'half a thought', 'half a thought']);
  });

  it('Ask on a to-do item closes the drawer of Desks and quotes the item (text, id, worker, link) in the composer, focused', async () => {
    await desk(withPilot((p) => { idle(p); p.todos = [todo]; }));
    await fire(() => $('[data-action="needs"]').click());
    await fire(() => $('[data-todo="t1"]').click()); // its menu
    await fire(() => $('[data-action="todo-ask"]').click());
    assert.ok(container.querySelector('[data-desk-drawer]') === null, 'closed');
    assert.deepEqual([$('#composer-quote').dataset.quoteOf, $('#composer-quote').textContent], ['todo', 'Asking about a to-domerge PR #7']);
    await act(() => new Promise<void>((r) => { setTimeout(r, 30); })); // past a focus return (the drawer's, Mantine's: none after an Ask)
    assert.ok(document.activeElement === input(), 'in the composer, not back on Needs you');
    await type(input(), 'is CI green?');
    await fire(() => $('#btn-send-enter').click());
    assert.deepEqual(posts('send'), [{ text: '> To-do: merge PR #7 (id t1, worker w-review, https://github.com/o/r/pull/7)\n\nis CI green?' }]);
  });

  it('has Ask off while its question is open, and none on a stopped Desk (no composer)', async () => {
    await desk(withPilot((p) => { p.todos = [todo]; }));
    await fire(() => $('[data-action="needs"]').click());
    await fire(() => $('[data-todo="t1"]').click());
    assert.equal($<HTMLButtonElement>('[data-action="todo-ask"]').disabled, true);
    await unmount();
    setAppState(withPilot((p) => { idle(p); p.paneId = null; p.headless!.status = 'stopped'; p.todos = [todo]; }));
    await stoppedDesk();
    await fire(() => $('[data-action="needs"]').click());
    await fire(() => $('[data-todo="t1"]').click());
    assert.ok(container.querySelector('[data-action="todo-done"]') && container.querySelector('[data-action="todo-ask"]') === null);
  });

  it("counts a stopped Desk's questions put off too, and says they wait for its start", async () => {
    setAppState(withPilot((p) => { const q = p.headless!.pending!; idle(p); p.paneId = null; p.headless!.status = 'stopped'; p.todos = []; p.headless!.deferred = [q, { ...q, id: 'q2' }]; }));
    await stoppedDesk();
    assert.match($('[data-action="needs"]').textContent!, /^Needs you · 2/);
    await fire(() => $('[data-action="needs"]').click());
    assert.equal($('[data-put-off]').textContent, '2 questions wait for your answer later, once it is started.');
  });

  it("a phone's bar on a stopped Desk never run (no usage, no models), with a warning: the warning alone, no row of tools", async () => {
    setAppState(withPilot((p) => {
      idle(p); p.paneId = null; p.headless!.status = 'stopped'; p.headless!.usage = null; p.headless!.models = []; p.schedules = [];
      p.headless!.warnings = [{ kind: 'canary', message: 'The Claude Code check failed', since: Date.now(), actions: [] }];
    }));
    await stoppedDesk();
    assert.ok(container.querySelector('#desk-status .desk-row') === null, 'no row');
    assert.match($('#desk-status').textContent!, /^⚠ The Claude Code check failed/, 'the warning first: nothing (a stray 0) before it');
  });
});

describe('the repository a Desk\'s message is about', () => {
  const input = () => $<HTMLTextAreaElement>('#pane-input');
  const key = draftKey('hl:pilot', 'pilot');
  // its own list: one directory; its agents (p1, p3, p4) are all in /home/u/repo's workspaces (p3 in its linked worktree)
  const withRepos = (repos: string[]) => ({ ...config, orchestrators: [{ ...config.orchestrators[0], name: 'pilot', repos }] });
  const shownItems = () => [...document.querySelectorAll<HTMLElement>('[data-repo-picker] [data-repo]')].map((e) => e.dataset.repo);
  const pickRepo = (path: string): Promise<void> => fire(() => document.querySelector<HTMLElement>(`[data-repo-picker] [data-repo="${path}"]`)!.click());
  const openPicker = async (repos: string[] = ['/home/u/site']): Promise<void> => {
    await fire(() => $('#btn-repo').click());
    await answer('GET /api/config', withRepos(repos));
  };
  beforeEach(() => { document.body.insertAdjacentHTML('beforeend', '<div id="modal-root"></div>'); });
  afterEach(() => { document.querySelector('#modal-root')?.remove(); });

  it('agentRepos: where the Desk\'s agents are, each once (a linked worktree\'s main checkout); no other Desk\'s', () => {
    assert.deepEqual(agentRepos(withPilot(), 'pilot'), ['/home/u/repo']);
    assert.deepEqual(agentRepos(withPilot((p) => { p.agents = ['p5']; }), 'pilot'), [], 'nowhere known');
    assert.deepEqual(agentRepos(withPilot(), 'nope'), []);
  });

  it('shows a path from ~ under the bridge\'s desk, its last part kept whole, all of it on hover; Edit… opens Settings on the Desk\'s Repositories', async () => {
    await desk(withPilot(idle));
    await fire(() => $('#btn-repo').click());
    await answer('GET /api/config', { ...withRepos(['/home/u/src/a-long-repository-name', '/srv/site']), home: '/home/u' });
    const path = (repo: string) => document.querySelector<HTMLElement>(`[data-repo-picker] [data-repo="${repo}"] [data-path]`)!;
    assert.deepEqual([...path('/home/u/src/a-long-repository-name').children].map((c) => c.textContent), ['~/src/', 'a-long-repository-name'], 'cut before its last part');
    assert.equal(path('/home/u/src/a-long-repository-name').title, '/home/u/src/a-long-repository-name');
    assert.deepEqual([path('/srv/site').textContent, path('/home/u/repo').textContent], ['/srv/site', '~/repo'], 'elsewhere as it is; an agent\'s too');
    assert.ok(document.querySelector('[data-repo-picker] [data-repo="/srv/site"] .mantine-Menu-itemLabel.min-w-0') !== null, 'its label may shrink: no sideways scroll');
    await fire(() => document.querySelector<HTMLElement>('[data-repo-picker] [data-action=repos-edit]')!.click());
    assert.equal(location.hash, '#/settings');
    assert.equal(settingsFieldAsked(), 'repos', 'its Repositories');
    settingsOpened();
    assert.equal(settingsFieldAsked(), null, 'for that open of Settings alone');
  });

  it('offers Any, its own list (read as it opens), then where its agents are; a pick shows above the composer and goes after the quote, then is gone', async () => {
    await desk(withPilot(idle));
    assert.equal(container.querySelector('#composer-repo'), null, 'none: the orchestrator chooses');
    assert.equal($('#btn-repo').getAttribute('aria-label'), 'Pick a repository');
    await openPicker();
    assert.deepEqual(shownItems(), ['', '/home/u/site', '/home/u/repo']);
    assert.ok(document.querySelector('[data-repo-picker] [data-repo=""] [aria-label=picked]') !== null, 'Any is the one picked');
    await pickRepo('/home/u/site');
    assert.equal($('#composer-repo').dataset.repo, '/home/u/site');
    assert.equal($('#composer-repo').textContent, 'In site/home/u/site');
    assert.equal($('#btn-repo').getAttribute('aria-label'), 'Repository: site');
    assert.equal(getRepo(key), '/home/u/site', 'kept with the draft');
    setQuote(key, '> To-do: review it (id t1)');
    await type(input(), 'take it');
    await fire(() => $('#btn-send-enter').click());
    assert.deepEqual(posts('send'), [{ text: '> To-do: review it (id t1)\n\n> Repository: /home/u/site\n\ntake it' }]);
    await answer('POST /api/orchestrators/pilot/send', { ok: true });
    assert.ok(container.querySelector('#composer-repo') === null && getRepo(key) === '', 'for that message only');
    // its own list naming the agents' repository too: once, under its own
    await openPicker(['/home/u/repo']);
    assert.deepEqual(shownItems(), ['', '/home/u/repo']);
  });

  it('✕ drops it; a failed read still offers Any and the agents\' repositories; a locked composer offers nothing', async () => {
    await desk(withPilot(idle));
    await fire(() => $('#btn-repo').click());
    await answer('GET /api/config', { error: { code: 'error', message: 'down' } }, 500);
    assert.deepEqual(shownItems(), ['', '/home/u/repo']);
    assert.match(document.querySelector('[data-repo-picker]')!.textContent!, /Could not read its list/);
    await pickRepo('/home/u/repo');
    await fire(() => $('#composer-repo [aria-label="Let the orchestrator choose the repository"]').click());
    assert.ok(container.querySelector('#composer-repo') === null && getRepo(key) === '');
    await unmount();
    setRepo(key, '/home/u/site');
    await desk(withPilot()); // its question open
    assert.ok($<HTMLButtonElement>('#btn-repo').disabled, 'locked');
    assert.equal($('#composer-repo').dataset.repo, '/home/u/site', 'shown with the locked draft');
  });

  it('■ gives its repository back to the picker, unless another is picked; the chat shows it over the words', async () => {
    await desk(withPilot((p) => { idle(p); p.headless!.status = 'working'; }));
    await fire(() => $('#btn-desk-interrupt').click());
    await answer('POST /api/orchestrators/pilot/interrupt', { ok: true, restore: { text: '> Replying to your message: The PR is ready\n\n> Repository: /home/u/site\n\nmerge it' } });
    assert.deepEqual([getQuote(key), getRepo(key), input().value], ['> Replying to your message: The PR is ready', '/home/u/site', 'merge it']);
    setRepo(key, '/home/u/repo');
    await fire(() => $('#btn-desk-interrupt').click());
    await answer('POST /api/orchestrators/pilot/interrupt', { ok: true, restore: { text: '> Repository: /home/u/site\n\nagain' } });
    assert.equal(getRepo(key), '/home/u/repo', 'the one on show stays');
    assert.equal(input().value, 'merge it\n\n> Repository: /home/u/site\n\nagain');
    await answer('/transcript', { ...transcript[0], items: [{ kind: 'user', text: '> Replying to your message: The PR is ready\n\n> Repository: /home/u/site\n\nmerge it', sidechain: false, ts: null }] });
    const bubble = $('#chat-log .chat-user');
    assert.equal(bubble.querySelector<HTMLElement>('.chat-repo')!.textContent, 'In /home/u/site');
    assert.equal(bubble.querySelector('.chat-md')!.textContent, 'merge it');
    assert.equal(bubble.dataset.quote, '> Replying to my message: merge it', 'a Reply quotes its words');
  });
});

describe('the topic a Desk\'s message goes under while its chat is filtered to one', () => {
  const input = () => $<HTMLTextAreaElement>('#pane-input');
  const key = draftKey('hl:pilot', 'pilot');
  const post = { kind: 'assistant' as const, text: '<!-- topic img (w-review): PR #1 is open -->\nIt waits for CI.', sidechain: false, ts: null };
  const said = { kind: 'user' as const, text: '> Topic: img — PR #1 is open\n\n> Repository: /home/u/site\n\nand the docs?', sidechain: false, ts: null };
  const send = async (text: string): Promise<void> => {
    await type(input(), text);
    await fire(() => $('#btn-send-enter').click());
    await answer('POST /api/orchestrators/pilot/send', { ok: true });
  };
  beforeEach(async () => {
    await desk(withPilot(idle));
    await answer('/transcript', { ...transcript[0], items: [post, said] });
  });
  afterEach(() => { setTopic('pilot', null); });

  it('not filtered: no chip, the message as ever; the chat shows the topic one was sent under over its words', async () => {
    assert.ok(container.querySelector('#composer-topic') === null);
    await send('hi');
    assert.deepEqual(posts('send'), [{ text: 'hi' }]);
    const bubble = $('#chat-log .chat-user');
    assert.deepEqual([bubble.querySelector('[data-sent-topic]')!.textContent, bubble.querySelector('.chat-repo')!.textContent, bubble.querySelector('.chat-md')!.textContent],
      ['# img', 'In /home/u/site', 'and the docs?']);
  });

  it('filtered: → # topic over the field, its line (with its summary) after the quote, before the repository, for each message', async () => {
    await fire(() => setTopic('pilot', 'img'));
    assert.deepEqual([$('#composer-topic').dataset.topicOf, $('#composer-topic').textContent], ['img', '→ # img']);
    await fire(() => { setQuote(key, quoteLine('you', 'It waits for CI.')); setRepo(key, '/home/u/site'); });
    await send('and the docs?');
    await send('thanks');
    assert.deepEqual(posts('send'), [{ text: '> Replying to your message: It waits for CI.\n\n> Topic: img — PR #1 is open\n\n> Repository: /home/u/site\n\nand the docs?' },
      { text: '> Topic: img — PR #1 is open\n\nthanks' }]);
  });

  it('× sends the next one without it, then it is back, or once the filter changes; Show all takes it away', async () => {
    const x = () => fire(() => $('#composer-topic [aria-label="Send this one without the topic"]').click());
    await fire(() => setTopic('pilot', 'img'));
    await x();
    assert.ok(container.querySelector('#composer-topic') === null);
    await send('unrelated');
    assert.equal($('#composer-topic').dataset.topicOf, 'img');
    await x();
    await fire(() => setTopic('pilot', null));
    assert.ok(container.querySelector('#composer-topic') === null);
    await fire(() => setTopic('pilot', 'img'));
    assert.equal($('#composer-topic').dataset.topicOf, 'img', 'filtered again: under it again');
    await fire(() => setTopic('pilot', null));
    await send('hi');
    await fire(() => setTopic('pilot', 'img'));
    // a × tapped while a send is on its way is the next message's
    await type(input(), 'slow');
    await fire(() => $('#btn-send-enter').click());
    await x();
    await answer('POST /api/orchestrators/pilot/send', { ok: true });
    assert.ok(container.querySelector('#composer-topic') === null);
    assert.deepEqual(posts('send'), [{ text: 'unrelated' }, { text: 'hi' }, { text: '> Topic: img — PR #1 is open\n\nslow' }]);
  });

  it('a topic that is no slug (a worker\'s tab title) is never sent; ■ gives a message back without its topic line', async () => {
    await fire(() => setTopic('pilot', 'Tab 1'));
    assert.ok(container.querySelector('#composer-topic') === null);
    await send('hi');
    assert.deepEqual(posts('send'), [{ text: 'hi' }]);
    await unmount();
    await desk(withPilot((p) => { idle(p); p.headless!.status = 'working'; }));
    await fire(() => $('#btn-desk-interrupt').click());
    await answer('POST /api/orchestrators/pilot/interrupt', { ok: true, restore: { text: said.text } });
    assert.deepEqual([getRepo(key), input().value], ['/home/u/site', 'and the docs?']);
  });
});

describe("what a Desk's latest reply suggests sending next", () => {
  const input = () => $<HTMLTextAreaElement>('#pane-input');
  const key = draftKey('hl:pilot', 'pilot');
  const reply = { kind: 'assistant' as const, text: 'PR #7 is ready.\n\n<!-- suggest\nマージした\nnot yet\n-->', sidechain: false, ts: null };
  const chat = (items: unknown[]): Promise<void> => answer('/transcript', { ...transcript[0], items });
  const chips = () => [...container.querySelectorAll<HTMLElement>('#composer-suggestions [data-suggestion]')].map((e) => e.dataset.suggestion);
  const chip = (s: string, action: 'send' | 'edit') => $<HTMLButtonElement>(`#composer-suggestions [data-suggestion="${s}"] [data-action=suggestion-${action}]`);

  it('shows them over the composer, never in the chat; a tap sends one as written, after the quote and repository, and they go; the draft stays', async () => {
    await desk(withPilot(idle));
    await chat([reply]);
    assert.deepEqual(chips(), ['マージした', 'not yet']);
    assert.equal($('#chat-log .chat-assistant .chat-md').textContent, 'PR #7 is ready.');
    await type(input(), 'a draft');
    await fire(() => { setQuote(key, '> To-do: review it (id t1)'); setRepo(key, '/home/u/site'); });
    await fire(() => chip('マージした', 'send').click());
    assert.deepEqual(posts('send'), [{ text: '> To-do: review it (id t1)\n\n> Repository: /home/u/site\n\nマージした' }]);
    assert.ok(chip('not yet', 'send').disabled, 'one at a time');
    await answer('POST /api/orchestrators/pilot/send', { ok: true });
    assert.ok(container.querySelector('#composer-suggestions') === null, 'gone once sent');
    assert.deepEqual([input().value, getQuote(key), getRepo(key)], ['a draft', '', '']);
  });

  it('the pencil puts one into the composer after the draft, to change first; a message sent from there takes them away', async () => {
    await desk(withPilot(idle));
    await chat([reply]);
    await type(input(), 'first');
    await fire(() => chip('not yet', 'edit').click());
    assert.equal(input().value, 'first\n\nnot yet');
    assert.ok(document.activeElement === input(), 'focused, to change it');
    assert.deepEqual(chips(), ['マージした', 'not yet'], 'still offered');
    await fire(() => $('#btn-send-enter').click());
    await answer('POST /api/orchestrators/pilot/send', { ok: true });
    assert.deepEqual(chips(), []);
  });

  it('none once anything followed the reply, none while its question is open or it works; a send that failed keeps them', async () => {
    await desk(withPilot(idle));
    await chat([reply, { kind: 'user', text: '[yoicks] w-a: working → done', sidechain: false, ts: null }]);
    assert.deepEqual(chips(), []);
    await unmount();
    await desk(withPilot()); // its question open
    await chat([reply]);
    assert.deepEqual(chips(), []);
    await unmount();
    await desk(withPilot(idle));
    await chat([reply]);
    // none while it works (a wake-up's turn: the reply's suggestions would go once its line came, dropping ■ under them)
    await fire(() => { setAppState(withPilot((p) => { idle(p); p.headless!.status = 'working'; })); paneViewOnState(); });
    assert.ok(container.querySelector('#chat-log [data-typing] #btn-desk-interrupt') !== null);
    assert.deepEqual(chips(), [], 'none while it works');
    await fire(() => { setAppState(withPilot(idle)); paneViewOnState(); });
    assert.deepEqual(chips(), ['マージした', 'not yet'], 'back once it is done, nothing having followed the reply');
    await fire(() => chip('not yet', 'send').click());
    await answer('POST /api/orchestrators/pilot/send', { error: { code: 'error', message: 'down' } }, 500);
    assert.deepEqual(chips(), ['マージした', 'not yet']);
    assert.ok(!chip('not yet', 'send').disabled);
    assert.ok(getToasts().some((t) => t.title === 'Send failed'));
  });
});

describe('around a headless orchestrator', () => {
  it('usageParts leaves out what is unknown', () => {
    const now = 1_000_000_000;
    assert.deepEqual(usageParts({ fiveHour: { utilization: 0.344, resetsAt: 0 }, sevenDay: { utilization: 0.69, resetsAt: 0 }, scoped: null, contextPct: null, at: now - 1000 }, now),
      [{ text: '5h 34%', stale: false }, { text: '7d 69%', stale: false }]);
    assert.deepEqual(usageParts({ fiveHour: null, sevenDay: null, scoped: [{ name: 'Fable', utilization: 0.04, resetsAt: 0 }, { name: 'Other', utilization: 0.5, resetsAt: 0 }], contextPct: 7, at: now - 11 * 60_000 }, now),
      [{ text: 'fable 4%', stale: true }, { text: 'other 50%', stale: true }, { text: 'ctx 7%', stale: false }]);
    assert.deepEqual(usageParts({ fiveHour: null, sevenDay: null, scoped: [], contextPct: null, at: 0 }, now), []);
  });

  it('resetRows says when each known limit resets: the time left and the clock time, or that it has reset', () => {
    const now = new Date(2026, 0, 15, 9, 0, 30).getTime(); // local: the clock times are
    const w = (utilization: number, resetsAt: number) => ({ utilization, resetsAt });
    assert.deepEqual(resetRows({ fiveHour: w(0.42, now + 45 * 60_000 - 30_000), sevenDay: w(0.34, now - 30_000), scoped: [{ name: 'Fable', ...w(0.04, now + 6 * 86_400_000 - 30_000) }],
      contextPct: 12, at: now - 1000 }, now), [
      { name: '5h', used: '42%', when: 'resets in 45m · today 09:45' },
      { name: '7d', used: '34%', when: 'has reset (today 09:00)' },
      { name: 'fable', used: '4%', when: 'resets in 6d · 1/21 09:00' }]);
    assert.deepEqual(resetRows({ fiveHour: w(0.1, 0), sevenDay: null, scoped: null, contextPct: 12, at: now }, now), [{ name: '5h', used: '10%', when: 'reset time unknown' }]);
    assert.deepEqual(resetRows({ fiveHour: null, sevenDay: null, scoped: null, contextPct: 12, at: now }, now), []);
  });

  it('untilText rounds up to whole minutes and names the two largest units', () => {
    const now = Date.UTC(2026, 0, 15, 9, 0, 30);
    const m = 60_000, h = 60 * m, d = 24 * h;
    assert.deepEqual([1, 30_000, m, m + 1, 45 * m, h, h + 1, 2 * h + 13 * m, 23 * h + 59 * m + 1, d, 3 * d + 4 * h + 59 * m, 7 * d].map((ms) => untilText(now + ms, now)),
      ['1m', '1m', '1m', '2m', '45m', '1h', '1h1m', '2h13m', '1d', '1d', '3d4h', '7d']);
    assert.deepEqual([0, -1, -h].map((ms) => untilText(now + ms, now)), ['', '', '']);
  });

  it('the Claude Code check reads as off when none has run or the last is over a day old', () => {
    const now = Date.now();
    assert.match(claudeCheckText(null, now), /none yet: the periodic check is off/);
    assert.match(claudeCheckText({ at: now - 60_000, version: '2.1.322', ok: true, failed: [] }, now), /^2\.1\.322 passed, 1m ago$/);
    assert.match(claudeCheckText({ at: now - 30 * 3_600_000, version: '2.1.330', ok: false, failed: ['interrupt'] }, now),
      /^2\.1\.330 failed \(interrupt\), 30h ago: none since, the periodic check looks off$/);
  });

  it("shows the bridge's [yoicks] words as a dim line, escaped, the worker's name a button", () => {
    const line = chatDom([{ kind: 'user', text: '[yoicks] w-1: working → done <b>', sidechain: false, ts: null }]).querySelector('.chat-item.chat-notice')!;
    assert.equal(line.textContent, '[yoicks] w-1: working → done <b>'); // its words as text: no <b> element
    assert.equal(line.querySelector('b'), null);
    assert.equal(line.querySelector<HTMLElement>('button.chat-notice-agent')!.dataset.agent, 'w-1');
  });
});
