// @vitest-environment happy-dom
// The shell (app/App.tsx) as main.tsx starts it, over index.html's first paint, with a token stored:
// routing end to end over the real screens, the agent actions, the SW's navigate message,
// visibilitychange, the viewport, the dot and the banner. A fake bridge and socket. The tests run
// in order on one started app: each goes from where the one before left it.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, it, vi } from 'vitest';
import assert from 'node:assert/strict';
import { StrictMode, act } from 'react';
import { createRoot } from 'react-dom/client';
import { apiGet } from '../shared/api.ts';
import { openAgent, openAgentNamed } from './nav.ts';
import { clearToasts, getToasts } from '../shared/notify.ts';
import { emit, setAppState, store } from '../shared/store.ts';
import type { AppState, WsMessage } from '../types.ts';
import { WIDE_QUERY } from '../theme.ts';
import { App, start } from './App.tsx';
import { closeDeskDrawer } from '../desk/DeskDrawer.tsx';
import { previewImage } from './Modals.tsx';
import { config, read, state as recorded, transcript } from '../../test/contract.gen.ts';
import { fakeMedia, mantine, settle } from '../../test/render.ts'; // and the act environment (settle: on the fake timers)

// The socket: the shell's message handler (the first to subscribe; pane views come later), and each
// watch sent (the pane, its mode, hidden).
const watches: string[] = [];
let push: ((msg: WsMessage) => void) | null = null;
vi.mock('../shared/ws.ts', () => ({
  onWsMessage: (fn: (msg: WsMessage) => void) => { push ??= fn; return () => {}; },
  wsConnect: () => {},
  wsSendWatch: () => { watches.push(`${store.view.activePaneId}:${store.view.paneViewMode}${document.hidden ? ':hidden' : ''}`); },
}));

// The bridge: every request waits until the test answers it.
interface Req { method: string; url: string; answered: boolean; answer: (status: number, body: unknown) => void }
const reqs: Req[] = [];
vi.stubGlobal('fetch', (url: string, init: RequestInit = {}) => new Promise((res) => {
  reqs.push({ method: init.method ?? 'GET', url, answered: false, answer: (status, body) => res({ ok: status < 400, status, json: async () => body }) });
}));
// A phone's width until a test says otherwise: no PC sidebar.
const setWide = fakeMedia(WIDE_QUERY, false);
/** Answers every open request `${method} ${url}` containing `match` (StrictMode starts a pane's view twice). */
async function answer(match: string, body: unknown, status = 200): Promise<void> {
  const open = reqs.filter((q) => !q.answered && `${q.method} ${q.url}`.includes(match));
  assert.ok(open.length, `no open request ${match}`);
  await act(async () => {
    for (const r of open) { r.answered = true; r.answer(status, body); }
    for (let i = 0; i < 20; i++) await Promise.resolve();
  });
  await settle(); // a hash it set routes on the next task
}
const reads = (paneId: string): number => reqs.filter((q) => q.url.startsWith(`/api/panes/${paneId}/read?source=visible`)).length;
// a view's first look at a Claude pane (opened on its chat): its transcript's GET
const transcripts = (paneId: string): number => reqs.filter((q) => q.url === `/api/panes/${encodeURIComponent(paneId)}/transcript`).length;

const go = async (hash: string): Promise<void> => { location.hash = hash; await settle(); };
// A screen to open panes over: a stopped Desk (the recorded State's work), with no view of its own
const BASE = '#/desk/work';
/** `hash` opened from no screen of the app (a link, a notification with the app closed): a hashchange from no hash.
 *  happy-dom's replaceState fires hashchange, as no browser does: the empty hash's own route (a replace by the default
 *  Desk) is held back, and recorded by a spy on replace. */
const openAfresh = async (hash: string): Promise<void> => {
  vi.spyOn(location, 'replace').mockImplementationOnce(() => {});
  history.replaceState(history.state, '', location.pathname);
  await settle();
  history.replaceState(history.state, '', hash);
  await settle();
};
/** A Desk on show (running or stopped). */
const onDesk = (): boolean => /^#\/desk\/./.test(location.hash) && !!$('#screen #screen-pane.screen-home, #screen #screen-desk-stopped');
const click = async (el: Element | null): Promise<void> => {
  assert.ok(el, 'nothing to click');
  await act(async () => { (el as HTMLElement).click(); });
  await settle();
};
const $ = (sel: string): HTMLElement | null => document.querySelector<HTMLElement>(sel);
/** A running Desk's Clear, Stop or Reload rules: its status bar's ⋮, then the item. */
const deskAction = async (item: 'clear' | 'stop' | 'reload'): Promise<void> => { await click($('#btn-desk-menu')); await click($(`#hm-${item}`)); };
/** ⚙, on a Desk: a phone's at its drawer of Desks' rail (the drawer opened first), a PC's at its sidebar's. */
const gear = async (): Promise<void> => {
  if (!$('#btn-settings')) await click($('#topbar-left #btn-desks'));
  await click($('#btn-settings'));
};
/** The agent rows of the phone's drawer of Desks, its Desk's (not Other's). */
const drawerRows = (): HTMLElement[] => [...document.querySelectorAll<HTMLElement>('[data-desk-drawer] :is([data-panel=needs], [data-panel=agents]) .agent-row')];
/** "personal" runs (hl:personal); "work" doesn't, its account running p1, p3, p6 and p7 */
const fresh = (): AppState => {
  const s = structuredClone(recorded);
  s.orchestrators[1].agents = ['p1', 'p3', 'p6', 'p7'];
  return s;
};
const toastTitles = (): string[] => getToasts().map((t) => t.title);

// The page outside a browser: the visual viewport, a secure context with a service worker
// (its messages, and the OS notifications it shows), the page's visibility.
const vv = Object.assign(new EventTarget(), { height: 700, scale: 1 });
Object.defineProperty(window, 'visualViewport', { configurable: true, value: vv });
Object.defineProperty(window, 'isSecureContext', { configurable: true, value: true });
const closed: string[] = [];
const reg = { getNotifications: async ({ tag }: { tag: string }) => [{ close: () => closed.push(tag) }] };
const sw = Object.assign(new EventTarget(), { getRegistration: async () => reg });
Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: sw });
let hidden = false;
Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
// A link's hash as a browser follows it: the new entry has no state (happy-dom's copies the one it leaves, so a sheet on
// its own entry, the drawer of Desks', would ride along to the next screen)
const hashProp = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(location), 'hash')!;
Object.defineProperty(location, 'hash', {
  configurable: true,
  get: hashProp.get,
  set(hash: string) {
    const from = location.href;
    hashProp.set!.call(location, hash);
    if (location.href !== from) history.replaceState(null, '');
  },
});

beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }); });
afterEach(async () => {
  // a drawer of Desks a test left open (shown again by a Back onto its entry): closed, its entry taken back off
  if ($('[data-desk-drawer]')) { closeDeskDrawer(); await settle(); }
  vi.useRealTimers();
  clearToasts();
});

describe('App', () => {
  it("draws over index.html's first paint; until the first State the screen is empty, then a fresh open lands on the Desk used last", async () => {
    const html = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../../index.html'), 'utf8');
    document.body.innerHTML = html.slice(html.indexOf('<body>') + '<body>'.length, html.indexOf('<script'));
    localStorage.setItem('herdr_token', 't');
    localStorage.setItem('herdr_home', 'work');
    history.replaceState(null, '', '/');
    const replace = vi.spyOn(location, 'replace');
    start();
    await act(async () => { createRoot(document.getElementById('app')!).render(<StrictMode>{mantine(<App />)}</StrictMode>); });

    assert.equal(document.querySelectorAll('#topbar').length, 1, 'one topbar');
    assert.equal(document.querySelectorAll('#screen').length, 1);
    assert.equal(document.querySelectorAll('#toast-container').length, 1);
    assert.equal($('#topbar')!.style.display, '');
    assert.equal($('#topbar-title')!.textContent, 'Yoicks');
    assert.equal($('#screen')!.childElementCount, 0);
    assert.equal($('#conn-dot')!.title, 'Disconnected');
    assert.equal($('#reconnect-banner')!.classList.contains('visible'), false, 'no banner before the first link change');

    const s = fresh();
    s.orchestrators[1].paneId = 'hl:work'; // both run: "work", used last, wins over the first
    s.orchestrators[1].headless.status = 'idle';
    store.wsConnected = true;
    await answer('GET /api/state', s);
    assert.deepEqual(replace.mock.calls.map((c) => c[0]), ['#/desk/work']);
    assert.equal(location.hash, '#/desk/work');
    assert.ok($('#screen #screen-pane.screen-desk'), 'the Desk');
    assert.equal(store.view.activePaneId, 'hl:work');
    assert.ok($('#topbar-left #btn-desks'), "the Desk's topbar: its square, its drawer of Desks");
    assert.equal($('#conn-dot')!.className, 'conn-dot connected');
    assert.equal($('#conn-dot')!.title, 'Connected');
    replace.mockRestore();
  });

  it('keeps --app-height at the visual viewport height: the keyboard shrinks it, a pinch zoom does not', async () => {
    const height = () => document.documentElement.style.getPropertyValue('--app-height');
    assert.equal(height(), '700px');
    vv.height = 512; // the keyboard
    vv.dispatchEvent(new Event('resize'));
    assert.equal(height(), '512px');
    Object.assign(vv, { height: 256, scale: 2 }); // zoomed in: the same screen shows half as many CSS px
    vv.dispatchEvent(new Event('resize'));
    assert.equal(height(), '512px');
    Object.assign(vv, { height: 700, scale: 1 });
    vv.dispatchEvent(new Event('resize'));
  });

  it("opens an orchestrator's pane as its Desk, and a bare #/desk as the Desk used last", async () => {
    await go('#/pane/hl%3Apersonal');
    assert.equal(location.hash, '#/desk/personal');
    assert.equal(store.view.activePaneId, 'hl:personal');
    assert.equal(localStorage.getItem('herdr_home'), 'personal');
    await go('#/desk/work');
    await go('#/desk'); // "personal" comes first; "work" was used last
    assert.equal(location.hash, '#/desk/work');
    assert.equal(store.view.activePaneId, 'hl:work');
  });

  it("a Desk's drawer of Desks lists its account; a pane opens in a drawer over the Desk, which stays as it is, and closes back to it when the pane goes", async () => {
    await act(async () => push!({ type: 'state', state: fresh() }));
    await go(BASE);
    await click($('#topbar-left #btn-desks'));
    const ids = drawerRows().map((c) => c.dataset.paneId).sort();
    assert.deepEqual(ids, ['p1', 'p3', 'p6', 'p7'], 'its account\'s');
    const desk = $('#screen #screen-desk-stopped');
    await click($('[data-desk-drawer] .agent-row[data-pane-id="p1"]')); // its menu
    await click($('[data-agent-more="p1"] [data-action="show"]')); // Open
    assert.equal(location.hash, '#/pane/p1');
    assert.ok(!$('[data-desk-drawer]') && $('#modal-root .agent-drawer #screen-pane'), 'the drawer of Desks closed, the pane in the drawer');
    history.back();
    await settle();
    assert.ok(location.hash === BASE && !$('.agent-drawer #screen-pane'));
    assert.ok($('[data-desk-drawer]') && $('#screen #screen-desk-stopped') === desk, 'Back onto its entry: the drawer of Desks it was opened from, over the same Desk');
    await click($('#btn-desk-drawer-close'));
    assert.ok(!$('[data-desk-drawer]') && location.hash === BASE);
    // opened over it (a sidebar row, a notification): in the entry the one before left ahead
    await go('#/pane/p1');
    const opened = history.length;
    assert.ok($('#modal-root .agent-drawer #screen-pane'), 'the pane, in the drawer');
    assert.ok($('#screen #screen-desk-stopped') === desk, 'the Desk under it, the same element');
    assert.match($('.agent-drawer-head')!.textContent!, /claude/);
    assert.ok(document.activeElement === $('.agent-drawer-head'), 'the focus starts on its header, not on ✕');
    assert.equal(store.view.activePaneId, 'p1');
    const inert = (sel: string): boolean => $(sel)!.hasAttribute('inert');
    assert.ok(inert('#screen') && inert('#topbar') && inert('#reconnect-banner'), 'the screen under it out of reach');
    assert.ok(!$('#sidebar') || !inert('#sidebar'), "a wide screen's sidebar stays usable");
    await act(async () => push!({ type: 'pane_gone', paneId: 'p1' }));
    await settle();
    assert.deepEqual(toastTitles(), ['Pane closed']);
    assert.equal(location.hash, BASE);
    assert.ok(!$('.agent-drawer #screen-pane'), 'the drawer closed');
    assert.ok($('#screen #screen-desk-stopped') === desk, 'back on the same Desk');
    assert.ok(!$('#screen')!.hasAttribute('inert') && !$('#topbar')!.hasAttribute('inert'));
    assert.equal(history.length, opened, 'the close went back: no entry left over');
  });

  it("titles a drawer by herdr's name for its agent, else by the agent kind, with the location beside and its purpose under them", async () => {
    await go(BASE);
    await go('#/pane/p3');
    assert.equal($('.agent-drawer-head .topbar-title')!.textContent, 'w-review· repo-wt-feat / featレビューの指摘を直す');
    assert.equal($<HTMLElement>('.agent-drawer-head .title-purpose')!.title, 'レビューの指摘を直す', 'all of it on hover');
    const was = store.appState!;
    const s = structuredClone(was);
    s.workspaces.flatMap((w) => w.tabs).find((t) => t.panes.some((p) => p.paneId === 'p3'))!.label = 'w-review';
    await act(async () => push!({ type: 'state', state: s }));
    assert.equal($('.agent-drawer-head .topbar-title')!.textContent, 'w-review· repo-wt-featレビューの指摘を直す', 'a tab labelled by the name: not again');
    s.purposes = {};
    await act(async () => push!({ type: 'state', state: structuredClone(s) }));
    assert.equal($('.agent-drawer-head .topbar-title')!.textContent, 'w-review· repo-wt-feat', 'no purpose: the name');
    s.models = { p3: 'claude-opus-5-5' };
    await act(async () => push!({ type: 'state', state: structuredClone(s) }));
    assert.equal($('.agent-drawer-head .topbar-title')!.textContent, 'w-review· Opus 5.5 · repo-wt-feat', 'its model before the location');
    await act(async () => push!({ type: 'state', state: was }));
    await go(BASE);
    await go('#/pane/p7');
    assert.equal($('.agent-drawer-head .topbar-title')!.textContent, 'codex· repo / 2');
  });

  it("a pane gone under an image preview closes both: the preview's entry, then the drawer's", async () => {
    await go(BASE);
    await go('#/pane/p1');
    await act(async () => previewImage('data:image/png;base64,AA==', 'shot'));
    assert.ok($('#modal-root .image-preview'));
    await act(async () => push!({ type: 'pane_gone', paneId: 'p1' }));
    await settle(50);
    assert.equal(location.hash, BASE);
    assert.ok(!$('#modal-root .image-preview') && !$('.agent-drawer #screen-pane'));

    // the preview closed by hand, its Back still under way, as the pane goes: one Back each, no further.
    // A browser's Back lands a task later (happy-dom's at once).
    const realBack = history.back.bind(history);
    const later = vi.spyOn(history, 'back').mockImplementation(() => { setTimeout(realBack, 0); });
    await go(BASE);
    await go('#/pane/p1');
    await act(async () => previewImage('data:image/png;base64,AA==', 'shot'));
    await act(async () => {
      $('#modal-root .image-preview-close')!.click();
      push!({ type: 'pane_gone', paneId: 'p1' });
    });
    await settle(50);
    later.mockRestore();
    assert.equal(location.hash, BASE);
    assert.ok(!$('#modal-root .image-preview') && !$('.agent-drawer #screen-pane'));
  });

  it('leaves a pane a State no longer has', async () => {
    await go(BASE);
    await go('#/pane/p2');
    assert.ok($('.agent-drawer #screen-pane'));
    const s = fresh();
    s.workspaces[0].tabs[1].panes = s.workspaces[0].tabs[1].panes.filter((p) => p.paneId !== 'p2');
    s.orchestrators[1].paneId = 'hl:work';
    s.orchestrators[1].headless.status = 'idle';
    await act(async () => push!({ type: 'state', state: s }));
    await act(async () => push!({ type: 'state', state: s })); // a second State before the close lands says nothing again
    await settle();
    assert.deepEqual(toastTitles(), ['Pane closed']);
    assert.equal(location.hash, BASE);
  });

  it("opens a pane over a Desk, whose view waits under it; closing goes back to the Desk as it was, its view going on", async () => {
    await act(async () => push!({ type: 'state', state: fresh() }));
    await go('#/desk/personal');
    await answer('/api/panes/hl%3Apersonal/transcript', transcript[0]);
    const desk = $('#screen #screen-pane.screen-desk');
    const log = $('#screen #chat-log');
    const deskLooks = transcripts('hl:personal');
    const watched = watches.length;
    await go('#/pane/p1');
    assert.equal(watches[watched], 'p1:chat', 'a Claude pane: its chat from the first watch (no screen read for nothing)');
    await answer('/api/panes/p1/transcript', transcript[0]);
    assert.ok($('#screen #screen-pane.screen-desk') === desk, 'the Desk under it, as it was');
    assert.ok($('.agent-drawer #screen-pane'));
    assert.equal(store.view.deskMode, false);
    assert.equal(watches.at(-1), 'p1:chat', 'the watch follows the drawer (a Claude pane: on its chat)');
    const close = $('#btn-drawer-close')!;
    await act(async () => { close.click(); close.click(); }); // a double tap goes back once
    await settle();
    assert.equal(location.hash, '#/desk/personal');
    assert.ok(!$('.agent-drawer #screen-pane'));
    assert.ok($('#screen #screen-pane.screen-desk') === desk && $('#screen #chat-log') === log, 'the same Desk, the same chat: nothing drawn afresh');
    assert.ok(log!.querySelectorAll('.chat-item').length > 0, 'its chat as it was, not emptied');
    assert.equal(transcripts('hl:personal'), deskLooks, 'no new view: nothing read again');
    assert.equal(store.view.activePaneId, 'hl:personal');
    assert.equal(watches.at(-1), 'hl:personal:chat', 'its watch back');
  });

  it('a Desk whose orchestrator stopped under the drawer is drawn afresh on close, its old view gone', async () => {
    await act(async () => push!({ type: 'state', state: fresh() }));
    await go(BASE);
    await go('#/desk/personal');
    await answer('/api/panes/hl%3Apersonal/transcript', transcript[0]);
    await go('#/pane/p1');
    const s = fresh();
    s.orchestrators[0].paneId = null;
    s.orchestrators[0].headless.status = 'stopped';
    await act(async () => push!({ type: 'state', state: s }));
    const looks = transcripts('hl:personal');
    const close = $('#btn-drawer-close')!;
    await act(async () => close.click());
    await settle();
    assert.equal(location.hash, '#/desk/personal');
    assert.ok($('#screen #screen-desk-stopped'), 'the stopped Desk, drawn afresh');
    assert.ok(!$('#screen #chat-log'));
    assert.ok(!watches.at(-1)!.startsWith('hl:personal:'), 'no watch for the gone pane');
    assert.equal(transcripts('hl:personal'), looks, 'the old view reads nothing');
  });

  it("agents opened one after another from a Desk's drawer of Desks, the sidebar, a [yoicks] notice and a notification: one drawer, its header the latest's; one Back closes it", async () => {
    // happy-dom's replace() adds an entry, as assign() does: a browser's, in place
    const replace = vi.spyOn(location, 'replace').mockImplementation((url: string | URL) => {
      const oldURL = location.href;
      history.replaceState(history.state, '', String(url));
      dispatchEvent(new HashChangeEvent('hashchange', { oldURL, newURL: location.href }));
    });
    await go(BASE);
    await click($('#topbar-left #btn-desks'));
    await click($('[data-desk-drawer] .agent-row[data-pane-id="p1"]')); // the drawer of Desks: the row's menu
    await click($('[data-agent-more="p1"] [data-action="show"]')); // its Open
    await settle();
    const before = history.length;
    await act(async () => openAgent('p2')); // the sidebar's (and Clear's)
    await settle();
    await act(async () => openAgentNamed('w-review')); // a [yoicks] notice's worker: p3
    await settle();
    await act(async () => { sw.dispatchEvent(new MessageEvent('message', { data: { type: 'navigate', url: '#/pane/p1' } })); }); // a notification
    await settle();
    await act(async () => openAgent('p3'));
    await settle();
    assert.equal(location.hash, '#/pane/p3');
    const heads = document.querySelectorAll('.agent-drawer .agent-drawer-head');
    assert.equal(heads.length, 1, 'one header: none left over from the agents before');
    assert.equal(heads[0].querySelector('.topbar-title')!.textContent, 'w-review· repo-wt-feat / featレビューの指摘を直す');
    assert.equal(document.querySelectorAll('.agent-drawer #screen-pane').length, 1, 'one body');
    assert.equal(history.length, before, 'one entry: switched in place');
    history.back(); // the phone's Back: closes it
    await settle();
    assert.equal(location.hash, BASE);
    assert.ok(!$('.agent-drawer #screen-pane') && !$('.agent-drawer .agent-drawer-head'));
    replace.mockRestore();
  });

  it('pane to pane replaces the entry (Back still closes the drawer); a pane opened afresh closes to the default Desk in its place', async () => {
    // happy-dom's replace() adds an entry, as assign() does: a browser's, in place
    const replace = vi.spyOn(location, 'replace').mockImplementation((url: string | URL) => {
      const oldURL = location.href;
      history.replaceState(history.state, '', String(url));
      dispatchEvent(new HashChangeEvent('hashchange', { oldURL, newURL: location.href }));
    });
    await go(BASE);
    await go('#/pane/p1');
    const before = history.length;
    await act(async () => { sw.dispatchEvent(new MessageEvent('message', { data: { type: 'navigate', url: '#/pane/p2' } })); });
    await settle();
    assert.equal(location.hash, '#/pane/p2');
    assert.equal(history.length, before, 'replaced');
    assert.equal(store.view.activePaneId, 'p2');
    for (const id of ['p3', 'p1', 'p3']) { // one agent after another (a notification, the sidebar): one drawer, in place
      await act(async () => { sw.dispatchEvent(new MessageEvent('message', { data: { type: 'navigate', url: `#/pane/${id}` } })); });
      await settle();
    }
    assert.equal(location.hash, '#/pane/p3');
    assert.equal(history.length, before, 'still the one entry');
    assert.equal(document.querySelectorAll('.agent-drawer #screen-pane').length, 1, 'one drawer');
    history.back(); // the phone's Back: closes it, through none of the agents seen before
    await settle();
    assert.equal(location.hash, BASE);
    assert.ok(!$('.agent-drawer #screen-pane'));

    await openAfresh('#/pane/p2'); // not from a list or a Desk: an empty screen under it, no Desk's view beside the drawer's
    assert.ok($('.agent-drawer #screen-pane') && $('#screen')!.childElementCount === 0, 'nothing under it');
    assert.equal($('#topbar-title')!.textContent, 'Yoicks');
    replace.mockClear();
    await click($('#btn-drawer-close'));
    await settle();
    assert.equal(replace.mock.calls[0]?.[0], '#/desk', 'in its place: #/desk, then the default Desk');
    assert.ok(onDesk(), `the default Desk, drawn: ${location.hash}`);
    assert.ok(!$('.agent-drawer #screen-pane'));
    replace.mockRestore();
  });

  it("Escape closes the drawer, but not while the ⋮ menu or a confirm is over it; it closes those", async () => {
    await go(BASE);
    await go('#/pane/p1');
    const esc = (): Promise<void> => act(async () => { (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    await click($('#btn-agent-menu'));
    assert.ok($('[data-menu-dropdown]'));
    await esc();
    await settle();
    assert.ok(!$('[data-menu-dropdown]') && $('.agent-drawer #screen-pane') && location.hash === '#/pane/p1', 'only the menu closed');
    await click($('#btn-agent-menu'));
    await click($('#am-stop'));
    assert.ok($('#modal-root #cf-ok'));
    await esc();
    await settle();
    assert.ok(!$('#modal-root #cf-ok') && $('.agent-drawer #screen-pane') && location.hash === '#/pane/p1', 'only the confirm closed');
    await act(async () => { document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', isComposing: true, bubbles: true })); });
    await settle();
    assert.equal(location.hash, '#/pane/p1', "an IME's Escape doesn't close it");
    await act(async () => { document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', repeat: true, bubbles: true })); });
    await settle();
    assert.equal(location.hash, '#/pane/p1', "a held key's repeat doesn't close it");
    const own = document.body.appendChild(document.createElement('button')); // as a row's stop confirm in the sidebar beside it
    own.dataset.ownEscape = '';
    await act(async () => { own.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    own.remove();
    await settle();
    assert.equal(location.hash, '#/pane/p1', "an Escape that is another element's own (data-own-escape) doesn't close it");
    await esc();
    await settle();
    assert.equal(location.hash, BASE);
    assert.ok(!$('.agent-drawer #screen-pane'));
  });

  it('on a PC, the rail’s + opens Settings on the form for one more Desk, in the drawer’s place; Escape closes it to the screen under both', async () => {
    const replace = vi.spyOn(location, 'replace').mockImplementation((url: string | URL) => { // as a browser's
      const oldURL = location.href;
      history.replaceState(history.state, '', String(url));
      dispatchEvent(new HashChangeEvent('hashchange', { oldURL, newURL: location.href }));
    });
    await setWide(true);
    try {
      await go(BASE);
      await go('#/pane/p1');
      await click($('#sidebar #btn-desk-add'));
      await settle();
      assert.ok(location.hash === '#/settings' && !$('.agent-drawer #screen-pane') && $('#modal-root [data-settings-desk="+"][data-active]'),
        'Settings on one more Desk, in the drawer’s place');
      await act(async () => { document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
      await settle();
      assert.ok(location.hash === BASE && !$('#screen-settings'), 'back to the screen the drawer was over');
    } finally {
      await setWide(false);
      replace.mockRestore();
    }
  });

  it('an Escape from ⋮ right after its menu opens closes the menu, not the drawer; the next one closes the drawer', async () => {
    await go(BASE);
    await go('#/pane/p1');
    await click($('#btn-agent-menu'));
    assert.ok($('[data-menu-dropdown]'));
    // Mantine moves the focus into the menu a moment after it opens (a timer): an Escape before that comes from ⋮,
    // which Mantine's own handler (the dropdown's) never sees (e2e M2.escape under load)
    await act(async () => { $('#btn-agent-menu')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    await settle();
    assert.ok(!$('[data-menu-dropdown]') && !!$('.agent-drawer #screen-pane') && location.hash === '#/pane/p1', 'only the menu closed');
    await act(async () => { (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    await settle();
    assert.equal(location.hash, BASE, 'the next Escape closes the drawer');
  });

  it("a stopped orchestrator's Desk has Start; its running Desk opens once the State shows it", async () => {
    const s = fresh(); // "work" stopped
    await act(async () => push!({ type: 'state', state: s }));
    await go('#/desk/work');
    assert.ok($('#screen #screen-desk-stopped'));
    assert.equal(store.view.activePaneId, null);
    assert.deepEqual([$('#topbar-left #btn-desks')?.textContent, $('#topbar-right')!.textContent], ['W', 'Needs you · 1'],
      "a stopped Desk's topbar: its square, and what waits on the user there (p6, blocked)");
    assert.ok(!$('#btn-desk-menu'), 'no ⋮ to a stopped Desk: nothing to do to its conversation (its settings are in Settings)');
    await click($('#btn-desk-start'));
    await answer('POST /api/orchestrators/work/start', { ok: true, paneId: 'p6' });
    assert.equal(($('#btn-desk-start') as HTMLButtonElement).disabled, true, 'starting until the State shows it');
    s.orchestrators[1].paneId = 'p6';
    await act(async () => push!({ type: 'state', state: s }));
    await settle();
    assert.equal(location.hash, '#/desk/work');
    assert.equal(store.view.activePaneId, 'p6');
    assert.ok($('#screen #screen-pane.screen-desk'));
  });

  it("a failed Start says so and frees the stopped Desk's button", async () => {
    await act(async () => push!({ type: 'state', state: fresh() }));
    await go('#/desk/work');
    await click($('#btn-desk-start'));
    await answer('POST /api/orchestrators/work/start', { error: { code: 'already_running', message: 'it runs' } }, 409);
    assert.deepEqual(toastTitles(), ['Could not start the orchestrator']);
    assert.equal(($('#btn-desk-start') as HTMLButtonElement).disabled, false);
  });

  it("a Clear that ends with no gap seen still lets go within 8s: a later exit shows the stopped Desk at once", async () => {
    await act(async () => push!({ type: 'state', state: fresh() }));
    await go('#/desk/personal');
    await deskAction('clear');
    await click($('#modal-root #cf-ok'));
    const r = reqs.find((q) => !q.answered && q.method === 'POST' && q.url === '/api/orchestrators/personal/clear')!;
    await act(async () => { r.answered = true; r.answer(200, { ok: true, paneId: 'hl:personal', name: 'personal' }); for (let i = 0; i < 20; i++) await Promise.resolve(); });
    await act(async () => { vi.advanceTimersByTime(8_000); }); // running all along
    assert.equal(store.view.activePaneId, 'hl:personal');
    const s = fresh();
    s.orchestrators[0].paneId = null; // it exits later (not a Clear)
    await act(async () => push!({ type: 'state', state: s }));
    await settle();
    assert.ok($('#screen #screen-desk-stopped'), 'no hold left over from the Clear');
  });

  it("a Desk whose orchestrator goes shows it stopped; a Clear holds for the replacement, up to 8s", async () => {
    await act(async () => push!({ type: 'state', state: fresh() }));
    await go('#/desk/personal');
    const s = fresh();
    s.orchestrators[0].paneId = null; // it exited (not a Clear): the stopped Desk at once
    await act(async () => push!({ type: 'state', state: s }));
    await settle();
    assert.equal(location.hash, '#/desk/personal');
    assert.equal(store.view.activePaneId, null);
    assert.ok($('#screen #screen-desk-stopped'));
    s.orchestrators[0].paneId = 'hl:personal'; // started again (elsewhere): its running Desk
    await act(async () => push!({ type: 'state', state: s }));
    await settle();
    assert.equal(store.view.activePaneId, 'hl:personal');

    // a Clear: the gap while its child is replaced holds the Desk, which runs on once it is back
    await deskAction('clear');
    await click($('#modal-root #cf-ok'));
    await act(async () => push!({ type: 'state', state: s })); // a push while the old child is still there
    s.orchestrators[0].paneId = null;
    await act(async () => push!({ type: 'state', state: s }));
    assert.equal(store.view.activePaneId, 'hl:personal', 'held through the gap');
    assert.ok(!$('#screen #screen-desk-stopped'), 'no stopped Desk meanwhile');
    await answer('POST /api/orchestrators/personal/clear', { ok: true, paneId: 'hl:personal', name: 'personal' });
    s.orchestrators[0].paneId = 'hl:personal';
    await act(async () => push!({ type: 'state', state: s }));
    await settle();
    assert.equal(store.view.activePaneId, 'hl:personal', 'running again');
    assert.ok($('#screen #screen-pane.screen-desk'));

    // a Clear whose replacement never shows: the stopped Desk after 8s
    await deskAction('clear');
    await click($('#modal-root #cf-ok'));
    s.orchestrators[0].paneId = null;
    await act(async () => push!({ type: 'state', state: s }));
    await act(async () => { vi.advanceTimersByTime(7_999); });
    assert.equal(store.view.activePaneId, 'hl:personal');
    assert.deepEqual(toastTitles().filter((t) => t === 'Orchestrator stopped'), []);
    await act(async () => { vi.advanceTimersByTime(1); });
    assert.ok(toastTitles().includes('Orchestrator stopped'));
    await settle();
    assert.equal(location.hash, '#/desk/personal');
    assert.ok($('#screen #screen-desk-stopped'));
    await answer('POST /api/orchestrators/personal/clear', { ok: true, paneId: 'hl:personal', name: 'personal' });
  });

  it('a stopped Desk that has never finished a turn says what a Desk is; one that has, only that it isn’t running', async () => {
    const s = fresh(); // "work": stopped, no turn yet
    await act(async () => push!({ type: 'state', state: s }));
    await go('#/desk/work');
    assert.match($('#screen-desk-stopped #desk-what')!.textContent!, /^A Desk is an orchestrator: a Claude Code session you talk to here/);
    assert.ok($('#btn-desk-start'));
    const ran = structuredClone(s);
    ran.orchestrators[1].headless.completionSeq = 3;
    await act(async () => push!({ type: 'state', state: ran }));
    assert.equal($('#desk-what'), null);
    assert.match($('#screen-desk-stopped')!.textContent!, /work is not running\.Start$/);
  });

  it('a State with no Desk shows what one is and Add a Desk, Settings in reach; the first Desk there is then opens', async () => {
    const none = fresh();
    none.orchestrators = [];
    await act(async () => push!({ type: 'state', state: none }));
    await go('#/desk/personal'); // a link to one that isn't there
    const screen = $('#screen #screen-no-desks');
    assert.ok(screen, 'no spinner');
    assert.equal(location.hash, '#/desk');
    assert.match(screen!.textContent!, /^No Desks yetA Desk is an orchestrator: a Claude Code session you talk to here.*Add a Desk$/);
    assert.equal($('#topbar-title')!.textContent, 'Yoicks');
    // another State without one: the same screen, not drawn afresh
    await act(async () => push!({ type: 'state', state: structuredClone(none) }));
    assert.equal($('#screen #screen-no-desks'), screen);
    await click($('#btn-desk-add-first')); // Settings, on the form for one more
    assert.ok(location.hash === '#/settings' && $('#modal-root [data-settings-desk="+"][aria-current]') && $('#modal-root [data-desk-editor=""]') === null);
    await answer('GET /api/config', config);
    assert.ok($('#modal-root [data-desk-editor=""]'));
    await click($('#modal-root #btn-settings-close'));
    await settle();
    // Settings, and back
    await click($('#topbar-right #btn-settings'));
    assert.equal(location.hash, '#/settings');
    assert.ok($('#modal-root #screen-settings'));
    await click($('#modal-root #btn-settings-close'));
    await settle();
    assert.ok($('#screen #screen-no-desks') && location.hash === '#/desk');
    // on a PC: the rail's + too, and ⚙ there
    await setWide(true);
    assert.ok($('#sidebar #btn-desk-add') && $('#sidebar #btn-settings') && $('#screen #screen-no-desks'));
    await setWide(false);
    // one is added and the bridge takes it up: a Desk opens (the one used last here, else the first running)
    await act(async () => push!({ type: 'state', state: fresh() }));
    await settle();
    assert.match(location.hash, /^#\/desk\/(personal|work)$/);
    assert.ok(!$('#screen-no-desks') && ($('#screen #screen-pane') || $('#screen #screen-desk-stopped')));
  });

  it("a Desk's failing schedules are on its warning line, whose Open is their sheet; ✕ closes it back to the Desk; Settings has them too, under the sheet", async () => {
    const s = fresh();
    await act(async () => push!({ type: 'state', state: s }));
    await go('#/desk/personal');
    const line = $('#desk-warnings [data-kind=schedules]')!;
    assert.match(line.textContent!, /^⚠ Schedule reviews failing · .+Open$/, "one's check failed (the recorded reviews)");
    await click(line.querySelector('[data-action=schedules]'));
    await answer('GET /api/config', config);
    assert.equal($('#modal-root .schedules-sheet .settings-sheet-title')!.textContent, 'Schedules · Personal');
    assert.equal(document.querySelectorAll('#modal-root [data-schedule]').length, 3);
    assert.equal(location.hash, '#/desk/personal', 'no route of its own');
    await click($('#btn-schedules-close'));
    assert.ok(!$('.schedules-sheet'));
    assert.equal(store.view.activePaneId, 'hl:personal');
    // ⚙: Settings on the Desk on screen, its schedules a row there; their sheet over it, which Escape closes alone
    await gear();
    await answer('GET /api/config', config);
    assert.equal($('#modal-root [data-action=schedules] .settings-row-value')!.textContent, '2 of 2 / 1 failing');
    await click($('#modal-root [data-action=schedules]'));
    await answer('GET /api/config', config);
    assert.ok($('.schedules-sheet') && location.hash === '#/settings');
    await act(async () => { document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    await settle();
    assert.ok(!$('.schedules-sheet') && $('#modal-root #screen-settings') && location.hash === '#/settings', 'Settings stays under it');
    await act(async () => { document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    await settle();
    assert.ok(!$('#screen-settings') && location.hash === '#/desk/personal', 'then Escape is Settings\'');
  });

  it("Settings opens a Desk's Rules sheet, whose Reload holds the Desk through the gap, as a Clear; ⋮'s Reload rules too, and a refusal says so", async () => {
    const s = fresh();
    s.orchestrators[0].headless.rulesStale = true; // its child runs on rules from before a save
    await act(async () => push!({ type: 'state', state: s }));
    await go('#/desk/personal');
    const rules = { local: 'Answer briefly.\n', rev: 'r1', editable: true, builtin: '# Orchestrator rules\n' };
    await gear(); // Settings, on the Desk on screen
    assert.equal($('#modal-root [data-action=rules] .settings-row-value')!.textContent, 'not read yet');
    await click($('#modal-root [data-action=rules]'));
    await answer('GET /api/orchestrators/personal/rules', rules);
    assert.equal(($('#modal-root #rules-input') as HTMLTextAreaElement).value, 'Answer briefly.\n');
    assert.equal(location.hash, '#/settings', 'no route of its own: over Settings');
    await click($('#modal-root #rules-reload'));
    assert.ok(!$('#rules-input') && $('#modal-root #screen-settings'), 'the sheet closes, Settings stays');
    await click($('#modal-root #btn-settings-close'));
    await settle();
    s.orchestrators[0].paneId = null; // its child ends…
    await act(async () => push!({ type: 'state', state: s }));
    assert.equal(store.view.activePaneId, 'hl:personal', 'held through the gap');
    assert.ok(!$('#screen #screen-desk-stopped'), 'no stopped Desk meanwhile');
    await answer('POST /api/orchestrators/personal/reload', { ok: true });
    s.orchestrators[0].paneId = 'hl:personal'; // …and is back, on the same session
    s.orchestrators[0].headless.rulesStale = false;
    await act(async () => push!({ type: 'state', state: s }));
    await settle();
    assert.equal(store.view.activePaneId, 'hl:personal');
    assert.ok($('#screen #screen-pane.screen-desk') && toastTitles().includes('Rules reloaded'));

    // the bridge refuses (its turn only just ended): said, and the Desk runs on
    s.orchestrators[0].headless.rulesStale = true;
    await act(async () => push!({ type: 'state', state: s }));
    await deskAction('reload');
    await answer('POST /api/orchestrators/personal/reload', { error: { code: 'busy', message: 'its turn has only just ended: reload its rules in a moment' } }, 409);
    await settle();
    assert.ok(toastTitles().includes('Reload failed'));
    assert.equal(store.view.activePaneId, 'hl:personal');
    assert.ok($('#screen #screen-pane.screen-desk'));

    // a failure that comes once another Desk is on show leaves that Desk's screen alone
    await deskAction('reload');
    await go('#/desk/work');
    assert.ok($('#screen #screen-desk-stopped'));
    await answer('POST /api/orchestrators/personal/reload', { error: { code: 'busy', message: 'it is working' } }, 409);
    await settle();
    assert.equal(location.hash, '#/desk/work');
    assert.ok($('#screen #screen-desk-stopped'), 'the other Desk, as it was');

    // …and one that comes after a Clear of the same Desk began leaves that Clear's hold
    await go('#/desk/personal');
    await deskAction('reload');
    await deskAction('clear');
    await click($('#modal-root #cf-ok'));
    s.orchestrators[0].paneId = null; // the Clear's gap
    await act(async () => push!({ type: 'state', state: s }));
    await answer('POST /api/orchestrators/personal/reload', { error: { code: 'not_running', message: "orchestrator personal isn't running" } }, 409);
    await settle();
    assert.equal(store.view.activePaneId, 'hl:personal', 'still held for the Clear');
    assert.ok(!$('#screen #screen-desk-stopped'));
    await answer('POST /api/orchestrators/personal/clear', { ok: true, paneId: 'hl:personal', name: 'personal' });
    s.orchestrators[0].paneId = 'hl:personal';
    await act(async () => push!({ type: 'state', state: s }));
    await settle();
  });

  it('Stop goes back to the Desk the pane came from; Clear goes to the new pane, or stays on a Desk', async () => {
    await act(async () => push!({ type: 'state', state: fresh() }));
    await go(BASE);
    await go('#/pane/p3');
    await click($('#btn-agent-menu'));
    await click($('#am-stop'));
    await click($('#modal-root #cf-ok'));
    await answer('DELETE /api/panes/p3', { ok: true });
    assert.deepEqual(toastTitles(), ['Stopped']);
    assert.equal(location.hash, BASE);

    await go('#/pane/p1');
    await click($('#btn-agent-menu'));
    await click($('#am-clear'));
    await click($('#modal-root #cf-ok'));
    await answer('POST /api/agents/p1/clear', { ok: true, paneId: 'p8' });
    assert.equal(location.hash, '#/pane/p8');

    // a Desk has no agent's ⋮: its square in its topbar, Clear and Stop on its status bar
    await go('#/desk/personal');
    assert.ok(!$('#btn-agent-menu') && $('#topbar #btn-desks'), "a Desk's topbar: its square, no agent-actions menu");
    await deskAction('clear');
    await click($('#modal-root #cf-ok'));
    await answer('POST /api/orchestrators/personal/clear', { ok: true, paneId: 'hl:personal', name: 'personal' });
    assert.equal(location.hash, '#/desk/personal', 'it stays on the Desk');
    assert.equal(store.view.activePaneId, 'hl:personal');
  });

  it("a Clear whose old pane goes before it answers opens the new pane, saying nothing of the old one's going", async () => {
    await act(async () => push!({ type: 'state', state: fresh() }));
    await go(BASE);
    await go('#/pane/p1');
    await click($('#btn-agent-menu'));
    await click($('#am-clear'));
    await click($('#modal-root #cf-ok'));
    await act(async () => push!({ type: 'pane_gone', paneId: 'p1' })); // herdr closed it first
    const s = fresh();
    s.workspaces[0].tabs[0].panes = s.workspaces[0].tabs[0].panes.filter((p) => p.paneId !== 'p1');
    await act(async () => push!({ type: 'state', state: s }));
    await settle();
    assert.equal(location.hash, '#/pane/p1', 'held for the new pane');
    await answer('POST /api/agents/p1/clear', { ok: true, paneId: 'p8' });
    assert.equal(location.hash, '#/pane/p8');
    assert.deepEqual(toastTitles(), ['Cleared']);
    await act(async () => push!({ type: 'state', state: fresh() }));
    await go(BASE);
  });

  it('a Clear answered while its drawer is closing (its Back under way) opens nothing', async () => {
    await act(async () => push!({ type: 'state', state: fresh() }));
    await go(BASE);
    await go('#/pane/p1');
    await click($('#btn-agent-menu'));
    await click($('#am-clear'));
    await click($('#modal-root #cf-ok'));
    const realBack = history.back.bind(history);
    let land = (): void => {};
    const later = vi.spyOn(history, 'back').mockImplementation(() => { land = realBack; });
    await click($('#btn-drawer-close')); // its Back not landed yet
    await answer('POST /api/agents/p1/clear', { ok: true, paneId: 'p8' });
    later.mockRestore();
    await act(async () => land());
    await settle();
    assert.equal(location.hash, BASE);
    assert.ok(!$('.agent-drawer #screen-pane'));
  });

  it("a Stop answered after another pane opened leaves that pane's drawer open", async () => {
    await act(async () => push!({ type: 'state', state: fresh() }));
    await go(BASE);
    await go('#/pane/p3');
    await click($('#btn-agent-menu'));
    await click($('#am-stop'));
    await click($('#modal-root #cf-ok'));
    await go('#/pane/p1'); // before the DELETE answers
    await answer('DELETE /api/panes/p3', { ok: true });
    assert.equal(location.hash, '#/pane/p1');
    assert.ok($('.agent-drawer #screen-pane'));
    await go(BASE);
  });

  it("a phone's Desk has its square and Needs you in its topbar, both its drawer of Desks; on a PC its column in the sidebar has them, and the topbar is the Desk's header", async () => {
    const s = fresh();
    s.orchestrators[0].todos = [{ id: 't1', text: 'Review the PR', agent: null, url: null, due: null, createdAt: 0 }];
    s.orchestrators[0].schedules = []; // none failing: no warning line
    await act(async () => push!({ type: 'state', state: s }));
    await go('#/desk/personal');
    await answer('/api/panes/hl%3Apersonal/transcript', transcript[0]); // its chat on show: its topics
    const bar = (): string => ['#sidebar', '#topbar-left #btn-desks', '#topbar-right [data-action="needs"]',
      '#desk-status #btn-desk-menu', '#topbar-right #btn-desk-menu', '#topbar #btn-settings', '#topbar #conn-dot', '#sidebar #btn-settings', '#sidebar #conn-dot']
      .map((sel) => ($(sel) ? 1 : 0)).join('');
    const marked = (): string | undefined => $<HTMLElement>('#desk-rail [aria-current="page"]')?.dataset.desk;
    assert.equal(bar(), '011100100', 'a phone: no sidebar; its square and Needs you in the topbar, ⋮ on its bar; the dot in the topbar, ⚙ in its drawer');
    assert.ok(!$('#topics-pane') && $('#topbar-right [data-action="topics-sheet"]'), 'a phone: no right pane, its topbar\'s Topics in its place');
    await click($('#topbar-right [data-action="needs"]'));
    assert.ok($('[data-desk-drawer] #desk-rail #btn-settings') && $('[data-desk-drawer] #desk-rail .conn-dot') && !$('[data-desk-drawer] #conn-dot'),
      "its drawer: the rail, ⚙ and the connection's dot at its bottom (the topbar's keeps the id)");
    assert.ok($('[data-desk-drawer] #desk-panel #desk-panel-name')?.textContent === 'Personal' && $('[data-desk-drawer] #desk-panel .desk-todo[data-todo="t1"]'),
      "its column: the Desk on show, its to-do item");
    await click($('#btn-desk-drawer-close'));
    assert.ok(!$('[data-desk-drawer]'));
    await setWide(true);
    assert.equal(bar(), '100010011', "a PC: the sidebar, ⚙ and the dot in its rail; the topbar the Desk's header, its ⋮ there; no square nor Needs you in it");
    assert.ok(!$('#desk-status'), 'no bar under it (no warnings)');
    assert.ok(!$('#topbar-title')!.textContent!.includes('Personal') && $('#topbar-title .desk-state'), 'its state alone');
    assert.ok($('#sidebar > #desk-panel #desk-panel-name')?.textContent === 'Personal' && marked() === 'personal', "the sidebar's column: the Desk on show");
    assert.ok($('#sidebar #desk-panel .desk-todo[data-todo="t1"]'), "it has the Desk's to-do item");
    assert.ok(!$('#screen #desk-panel'), 'nothing beside the Desk in #screen');
    assert.ok($('#app > #topics-pane') && !$('#topbar [data-action="topics"]') && !$('#topbar [data-action="topics-sheet"]'), 'its topics in the right pane, no Topics ▾ nor a phone\'s Topics');
    // in front of it, Settings or an agent's drawer: the Desk under them stays the sidebar's
    await go('#/settings');
    assert.ok(marked() === 'personal' && $('#desk-panel-name')?.textContent === 'Personal', 'under Settings');
    await go('#/desk/personal');
    await go('#/pane/p3');
    assert.ok(marked() === 'personal' && $('#desk-panel-name')?.textContent === 'Personal', 'under a drawer');
    assert.ok($('#app > #topics-pane')?.inert, 'its topics under the drawer too, out of reach');
    const actions = async (): Promise<string[]> => {
      await click($('#desk-panel .agent-row[data-pane-id="p1"]'));
      const got = [...document.querySelectorAll<HTMLElement>('#desk-panel [data-agent-more="p1"] [role="menuitem"]')].map((e) => e.dataset.action!);
      await click($('#desk-panel .agent-row[data-pane-id="p1"]')); // and closed again
      return got;
    };
    const under = await actions();
    assert.ok(under.includes('show') && !under.includes('ask'), "a row's menu in the column opens, without Ask: the Desk's composer is under the drawer");
    await go('#/desk/personal');
    assert.ok((await actions()).includes('ask'), 'the drawer closed: Ask again');
    await setWide(false);
    assert.equal(bar(), '011100100', 'a phone again');
    assert.ok(!$('#topics-pane'), 'no right pane');
    // a stopped Desk, the only one: on a PC its bar has nothing to show, so none; its column in the sidebar
    const one = fresh();
    one.orchestrators = [one.orchestrators[1]];
    await act(async () => push!({ type: 'state', state: one }));
    await go('#/desk/work');
    assert.ok($('#screen-desk-stopped') && $('#topbar-right [data-action="needs"]'), 'a phone: what waits there (p6) in its topbar');
    await setWide(true);
    assert.deepEqual([$('#topbar-title')!.textContent, $('#topbar-right')!.textContent, !!$('#topbar-right #btn-desk-menu')], ['stopped', '', false],
      'its state; a stopped Desk has no ⋮ (nothing to do to its conversation)');
    assert.ok($('#screen-desk-stopped') && !$('#desk-status') && $('#sidebar > #desk-panel #desk-panel-name')?.textContent === 'work', 'no bar, its column in the sidebar');
    await setWide(false);
    await go(BASE);
  });

  it("a pane's ⋮ has Open in herdr on a PC only: it focuses the pane in herdr and says so", async () => {
    await act(async () => push!({ type: 'state', state: fresh() }));
    await go(BASE);
    await go('#/pane/p3');
    await click($('#btn-agent-menu'));
    assert.ok($('#am-rename') && !$('#am-herdr'), 'a phone: none (it would switch the PC out of sight)');
    await click($('#btn-agent-menu'));
    await setWide(true);
    await click($('#btn-agent-menu'));
    assert.ok($('[data-menu-item]')?.id === 'am-herdr', 'first');
    await click($('#am-herdr'));
    await answer('POST /api/panes/p3/focus', { ok: true });
    assert.deepEqual(toastTitles(), ['Opened in herdr']);
    assert.equal(location.hash, '#/pane/p3', 'the drawer stays');
    clearToasts();
    await click($('#btn-agent-menu'));
    await click($('#am-herdr'));
    await answer('POST /api/panes/p3/focus', { error: { code: 'not_found', message: 'pane not found' } }, 404);
    assert.deepEqual(toastTitles(), ['Could not open in herdr']);
    await setWide(false);
    await go(BASE);
  });

  it("on a PC an agent row's menu has Open in herdr first, then Show here, its drawer; a [yoicks] notice's name opens it in herdr", async () => {
    await act(async () => push!({ type: 'state', state: fresh() }));
    await setWide(true);
    await go(BASE);
    await click($('#desk-panel .agent-row[data-pane-id="p3"]'));
    assert.equal(location.hash, BASE, 'a click on the row opens its menu, nothing else');
    assert.equal($('#desk-panel [data-agent-more="p3"] [role="menuitem"]')!.dataset.action, 'herdr', 'Open in herdr first');
    await click($('#desk-panel [data-agent-more="p3"] [data-action="herdr"]'));
    await answer('POST /api/panes/p3/focus', { ok: true });
    assert.deepEqual(toastTitles(), ['Opened in herdr']);
    assert.equal(location.hash, BASE, 'no drawer');
    clearToasts();
    await act(async () => openAgentNamed('w-review')); // p3
    await answer('POST /api/panes/p3/focus', { error: { code: 'not_found', message: 'pane not found' } }, 404);
    assert.deepEqual(toastTitles(), ['Could not open in herdr']);
    await act(async () => openAgent('hl:personal')); // an orchestrator's pane: its Desk, at every width
    await settle();
    assert.equal(location.hash, '#/desk/personal');
    await go(BASE);
    await click($('#desk-panel .agent-row[data-pane-id="p3"]'));
    await click($('#desk-panel [data-agent-more="p3"] [data-action="show"]'));
    await settle();
    assert.equal(location.hash, '#/pane/p3');
    assert.ok($('.agent-drawer #screen-pane'));
    assert.ok(!reqs.some((q) => !q.answered && q.url.endsWith('/focus')), 'Show here sends nothing');
    await setWide(false);
    await go(BASE);
    await click($('#topbar-left #btn-desks'));
    await click($('[data-desk-drawer] .agent-row[data-pane-id="p3"]'));
    assert.deepEqual([...document.querySelectorAll<HTMLElement>('[data-agent-more="p3"] [role="menuitem"]')].map((e) => e.dataset.action), ['show', 'stop'],
      'a phone: Open first, no Open in herdr (it would switch the PC out of sight)');
    await click($('[data-desk-drawer] .agent-row[data-pane-id="p3"]')); // and closed again
    clearToasts();
  });

  it("a phone's drawer of Desks is on an entry of its own: Escape (a row's menu's first), Back and ✕ close it; a Desk picked on its rail shows under it, which stays open, and ✕ then closes it there", async () => {
    // a browser's replace(): in place, the new entry with no state yet, and its popstate at once (the hashchange comes later)
    const replace = vi.spyOn(location, 'replace').mockImplementation((url: string | URL) => {
      history.replaceState(null, '', String(url));
      dispatchEvent(new PopStateEvent('popstate', { state: null }));
    });
    await act(async () => push!({ type: 'state', state: fresh() }));
    await go('#/desk/personal');
    const len = history.length;
    const drawer = (): HTMLElement | null => $('[data-desk-drawer]');
    const esc = (el: Element): Promise<void> => act(async () => { el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    $('#btn-desks')!.focus(); // as a tap's press does
    await click($('#btn-desks'));
    assert.ok(drawer() && typeof history.state?.deskDrawer === 'number' && history.length === len + 1 && location.hash === '#/desk/personal',
      'open, on an entry of its own at the same URL');
    assert.equal($<HTMLElement>('[data-desk-drawer] #desk-rail [aria-current="page"]')?.dataset.desk, 'personal');
    await esc(document.body);
    await settle();
    assert.ok(!drawer() && location.hash === '#/desk/personal' && history.state?.deskDrawer === undefined, 'Escape: closed, its entry taken back off');
    assert.ok(document.activeElement === $('#btn-desks'), 'the focus back on what opened it');
    await click($('#btn-desks'));
    await click($('[data-desk-drawer] .agent-row[data-pane-id="p1"]')); // its menu
    await esc($('[data-agent-more="p1"] [role="menuitem"]')!);
    await settle();
    assert.ok(drawer() && !$('[data-agent-more="p1"]'), "an Escape in a row's menu: the menu's");
    await esc(document.body);
    await settle();
    assert.ok(!drawer(), 'the next one the drawer’s');
    await click($('#btn-desks'));
    history.back(); // the phone's Back
    await settle();
    assert.ok(!drawer() && location.hash === '#/desk/personal', 'Back');
    // a Desk picked on its rail: shown under it, the drawer open on its column, on the same entry
    await click($('#btn-desks'));
    const open = history.length;
    await click($('[data-desk-drawer] #desk-rail a[data-desk="work"]'));
    assert.ok(drawer() && location.hash === '#/desk/work' && typeof history.state?.deskDrawer === 'number' && history.length === open, 'still open, on its entry, now the Desk\'s');
    assert.ok($('#screen #screen-desk-stopped') && $('[data-desk-drawer] #desk-panel-name')?.textContent === 'work', "work's screen under it, its column in it");
    assert.equal($<HTMLElement>('[data-desk-drawer] #desk-rail [aria-current="page"]')?.dataset.desk, 'work');
    // an agent opened from it and closed again: the drawer back on its entry, still known as moved
    await click($('[data-desk-drawer] .agent-row[data-pane-id="p1"]'));
    await click($('[data-agent-more="p1"] [data-action="show"]'));
    assert.ok(location.hash === '#/pane/p1' && !drawer(), "the agent's drawer in its place");
    await click($('#btn-drawer-close'));
    assert.ok(drawer() && location.hash === '#/desk/work', 'closed: the drawer of Desks again, over work');
    const back = vi.spyOn(history, 'back');
    await click($('#btn-desk-drawer-close'));
    assert.ok(!drawer() && location.hash === '#/desk/work' && history.state?.deskDrawer === undefined && back.mock.calls.length === 0,
      '✕: closed there, its entry the Desk\'s own (no Back, which would leave it)');
    back.mockRestore();
    history.back();
    await settle();
    assert.equal(location.hash, '#/desk/personal', 'Back then: the Desk before, as after a link');
    replace.mockRestore();
  });

  it("a PC's ⚙ (the sidebar's, in reach under a drawer) takes the drawer's place, as an overlay over an overlay does", async () => {
    const replace = vi.spyOn(location, 'replace').mockImplementation((url: string | URL) => { // as a browser's
      const oldURL = location.href;
      history.replaceState(history.state, '', String(url));
      dispatchEvent(new HashChangeEvent('hashchange', { oldURL, newURL: location.href }));
    });
    await act(async () => push!({ type: 'state', state: fresh() }));
    await setWide(true);
    await go(BASE);
    await go('#/pane/p3');
    const len = history.length;
    await click($('#sidebar #btn-settings'));
    await settle();
    assert.equal(location.hash, '#/settings');
    assert.equal(history.length, len, "in the drawer's entry");
    await click($('#btn-settings-close'));
    await settle();
    assert.equal(location.hash, BASE, 'back to the Desk, past the drawer');
    await setWide(false);
    replace.mockRestore();
  });

  it("a Desk's Stop (its ⋮) closes its orchestrator's pane after the confirm, and the Desk stays, stopped", async () => {
    await act(async () => push!({ type: 'state', state: fresh() }));
    await go('#/desk/personal');
    await deskAction('stop');
    await click($('#modal-root #cf-ok'));
    await answer('POST /api/orchestrators/personal/stop', { ok: true });
    assert.deepEqual(toastTitles(), ['Stopped']);
    const s = fresh();
    s.orchestrators[0].paneId = null;
    s.orchestrators[0].headless.status = 'stopped';
    await act(async () => push!({ type: 'state', state: s }));
    await settle();
    assert.equal(location.hash, '#/desk/personal');
    assert.ok($('#screen #screen-desk-stopped #btn-desk-start'));
  });

  it("Settings opens in front of a Desk, which runs on under it; ✕ closes it back to the Desk as it is", async () => {
    await act(async () => push!({ type: 'state', state: fresh() }));
    await go('#/desk/personal');
    const desk = $('#screen #screen-pane.screen-desk');
    const before = history.length;
    await gear();
    assert.equal(location.hash, '#/settings');
    assert.ok($('#modal-root .settings-sheet #screen-settings'), 'Settings, in its sheet');
    assert.ok($('#screen #screen-pane.screen-desk') === desk, 'the Desk under it, the same');
    assert.equal(store.view.activePaneId, 'hl:personal', 'running on');
    assert.ok($('#screen')!.hasAttribute('inert') && $('#topbar')!.hasAttribute('inert'));
    const deskReads = transcripts('hl:personal');
    await click($('#btn-settings-close'));
    assert.equal(location.hash, '#/desk/personal');
    assert.ok(!$('#screen-settings'));
    assert.ok($('#screen #screen-pane.screen-desk') === desk, 'not drawn afresh');
    assert.equal(transcripts('hl:personal'), deskReads, 'no new view');
    assert.ok(!$('#screen')!.hasAttribute('inert'));
    assert.equal(history.length, before + 2, "the close went back, onto the entry of the drawer of Desks ⚙ was in (a phone's)");
    assert.ok($('[data-desk-drawer] #btn-settings'), 'which shows again');
  });

  it("a Desk under Settings follows its orchestrator: stopped, or started again, it is drawn afresh under it", async () => {
    await act(async () => push!({ type: 'state', state: fresh() }));
    await go('#/desk/personal');
    await gear();
    const desk = $('#screen #screen-pane.screen-desk');
    const s = fresh();
    s.orchestrators[0].paneId = null;
    await act(async () => push!({ type: 'state', state: structuredClone(s) }));
    await settle();
    assert.equal(location.hash, '#/settings');
    assert.ok($('#screen #screen-desk-stopped') && $('#screen-settings'), 'stopped, under it');
    assert.ok(desk !== $('#screen #screen-pane.screen-desk'));
    s.orchestrators[0].paneId = 'hl:personal';
    await act(async () => push!({ type: 'state', state: structuredClone(s) }));
    await settle();
    assert.ok($('#screen #screen-pane.screen-desk') && $('#screen-settings'), 'running again, under it');
    assert.equal(watches.at(-1), 'hl:personal:chat', 'the watch follows');
    s.orchestrators[0].paneId = null;
    await act(async () => push!({ type: 'state', state: structuredClone(s) }));
    await settle();
    await click($('#btn-settings-close'));
    assert.equal(location.hash, '#/desk/personal');
    assert.ok($('#screen #screen-desk-stopped'));
    await act(async () => push!({ type: 'state', state: fresh() }));
    await settle();
  });

  it("a Desk's done under Settings is seen as Settings closes, not before; a Desk's Clear failing meanwhile leaves Settings over it", async () => {
    store.seenDone = {};
    await act(async () => push!({ type: 'state', state: fresh() }));
    await go('#/desk/personal');
    await deskAction('clear');
    await click($('#modal-root #cf-ok')); // its POST waits
    await gear();
    await answer('POST /api/orchestrators/personal/clear', { error: { code: 'boom', message: 'boom' } }, 500);
    assert.equal(location.hash, '#/settings');
    assert.ok($('#screen #screen-pane.screen-desk') && $('#screen-settings'), 'still over the Desk');
    assert.equal(store.view.activePaneId, 'hl:personal');
    const s = fresh();
    s.orchestrators[0].headless.status = 'done';
    s.orchestrators[0].headless.completionSeq = 11;
    await act(async () => push!({ type: 'state', state: s }));
    await settle();
    assert.equal(store.seenDone['hl:personal'], undefined, 'out of sight');
    await click($('#btn-settings-close'));
    assert.equal(location.hash, '#/desk/personal');
    assert.equal(store.seenDone['hl:personal'], 11, 'seen as Settings closes');
    clearToasts();
    await act(async () => push!({ type: 'state', state: fresh() }));
    await settle();
  });

  it("a Desk's Clear under Settings holds through the gap: closing Settings then shows no Start, and the replacement comes in", async () => {
    await act(async () => push!({ type: 'state', state: fresh() }));
    await go('#/desk/personal');
    await deskAction('clear');
    await click($('#modal-root #cf-ok'));
    await gear();
    await answer('POST /api/orchestrators/personal/clear', { ok: true, paneId: 'hl:personal', name: 'personal' });
    const gap = fresh();
    gap.orchestrators[0].paneId = null; // the old child gone, the new one not up yet
    await act(async () => push!({ type: 'state', state: gap }));
    await settle();
    assert.ok(!$('#screen #screen-desk-stopped'), 'held, not stopped');
    await click($('#btn-settings-close'));
    assert.equal(location.hash, '#/desk/personal');
    assert.ok(!$('#screen #screen-desk-stopped') && $('#screen #screen-pane.screen-desk'), 'still held: no Start');
    await act(async () => push!({ type: 'state', state: fresh() })); // the new child runs
    await settle();
    assert.equal(store.view.activePaneId, 'hl:personal');
    assert.ok(!$('#screen #screen-desk-stopped'));
    clearToasts();
    await act(async () => push!({ type: 'state', state: fresh() }));
    await settle();
  });

  it("a Desk's Clear under Settings whose replacement never shows: the toast after 8s, and the stopped Desk under it", async () => {
    await act(async () => push!({ type: 'state', state: fresh() }));
    await go('#/desk/personal');
    await deskAction('clear');
    await click($('#modal-root #cf-ok'));
    await gear();
    await answer('POST /api/orchestrators/personal/clear', { ok: true, paneId: 'hl:personal', name: 'personal' });
    const gap = fresh();
    gap.orchestrators[0].paneId = null;
    await act(async () => push!({ type: 'state', state: gap }));
    await act(async () => { vi.advanceTimersByTime(8_000); });
    await settle();
    assert.ok(toastTitles().includes('Orchestrator stopped'));
    assert.equal(location.hash, '#/settings', 'Settings stays');
    assert.ok($('#screen #screen-desk-stopped'), 'the stopped Desk under it');
    await click($('#btn-settings-close'));
    assert.ok($('#screen #screen-desk-stopped'));
    clearToasts();
    await act(async () => push!({ type: 'state', state: fresh() }));
    await settle();
  });

  it('Escape closes Settings; opened afresh (no Desk before it) it is in front of an empty screen and closes to the default Desk', async () => {
    await go(BASE);
    const desk = $('#screen #screen-desk-stopped');
    await go('#/settings');
    assert.ok($('#screen #screen-desk-stopped') === desk);
    await act(async () => { (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    await settle();
    assert.equal(location.hash, BASE);
    assert.ok(!$('#screen-settings') && $('#screen #screen-desk-stopped') === desk);

    const replace = vi.spyOn(location, 'replace');
    await openAfresh('#/settings');
    assert.ok($('#screen-settings') && $('#screen')!.childElementCount === 0, 'nothing under it');
    replace.mockClear();
    await click($('#btn-settings-close'));
    assert.equal(replace.mock.calls[0]?.[0], '#/desk');
    replace.mockRestore();
    await settle();
    assert.ok(onDesk(), `the default Desk, drawn: ${location.hash}`);
  });

  it("Settings taking the place of a drawer over a Desk whose orchestrator stopped meanwhile draws the Desk afresh", async () => {
    await act(async () => push!({ type: 'state', state: fresh() }));
    await go(BASE);
    await go('#/desk/personal');
    await go('#/pane/p1');
    const s = fresh();
    s.orchestrators[0].paneId = null; // stopped while the drawer was open
    await act(async () => push!({ type: 'state', state: s }));
    await act(async () => { sw.dispatchEvent(new MessageEvent('message', { data: { type: 'navigate', url: '#/settings' } })); });
    await settle();
    assert.equal(location.hash, '#/settings');
    assert.equal(store.view.activePaneId, null, 'stopped under Settings');
    assert.ok($('#screen #screen-desk-stopped'), 'drawn afresh');
    await act(async () => push!({ type: 'state', state: fresh() }));
    await settle();
  });

  it("Settings from a pane's drawer (a notification) takes the drawer's place; a pane from Settings takes its", async () => {
    const replace = vi.spyOn(location, 'replace').mockImplementation((url: string | URL) => { // as a browser's
      const oldURL = location.href;
      history.replaceState(history.state, '', String(url));
      dispatchEvent(new HashChangeEvent('hashchange', { oldURL, newURL: location.href }));
    });
    await act(async () => push!({ type: 'state', state: fresh() }));
    await go('#/desk/personal');
    const desk = $('#screen #screen-pane.screen-desk');
    const log = $('#screen #chat-log');
    await go('#/pane/p1');
    const len = history.length;
    const deskLooks = transcripts('hl:personal');
    await act(async () => { sw.dispatchEvent(new MessageEvent('message', { data: { type: 'navigate', url: '#/settings' } })); });
    await settle();
    assert.equal(location.hash, '#/settings');
    assert.equal(history.length, len, "in the drawer's entry");
    assert.ok(!$('.agent-drawer #screen-pane') && $('#screen-settings') && $('#screen #screen-pane.screen-desk'), 'over the Desk the drawer was over');
    assert.ok($('#screen #screen-pane.screen-desk') === desk && $('#screen #chat-log') === log, 'its view waiting under the drawer goes on: nothing drawn afresh');
    assert.equal(transcripts('hl:personal'), deskLooks, 'nothing read again');
    assert.equal(store.view.activePaneId, 'hl:personal', 'the Desk running again under it');
    assert.equal(watches.at(-1), 'hl:personal:chat');
    await act(async () => { sw.dispatchEvent(new MessageEvent('message', { data: { type: 'navigate', url: '#/pane/p3' } })); });
    await settle();
    assert.equal(location.hash, '#/pane/p3');
    assert.ok(!$('#screen-settings') && $('.agent-drawer #screen-pane'));
    await click($('#btn-drawer-close'));
    await settle();
    assert.equal(location.hash, '#/desk/personal', 'back to the Desk, past neither');
    replace.mockRestore();
  });

  it("routes the SW's navigate message; an orchestrator's pane lands on its Desk, drawn afresh", async () => {
    await act(async () => { sw.dispatchEvent(new MessageEvent('message', { data: { type: 'navigate', url: '#/pane/p2' } })); });
    await settle();
    assert.equal(location.hash, '#/pane/p2');
    await go('#/desk/personal');
    const before = transcripts('hl:personal');
    await act(async () => { sw.dispatchEvent(new MessageEvent('message', { data: { type: 'navigate', url: '#/pane/hl%3Apersonal' } })); });
    await settle();
    assert.equal(location.hash, '#/desk/personal');
    assert.ok(transcripts('hl:personal') > before, "a new view reads the orchestrator's transcript");
    assert.equal(store.view.activePaneId, 'hl:personal');
  });

  it('a chat pane’s watch goes on while hidden; back on screen it closes the open pane’s OS notifications and marks it seen', async () => {
    store.seenDone = {};
    hidden = true;
    await go('#/pane/p3'); // done (completionSeq 4); a Claude pane, on its chat (its transcript watch goes on while hidden)
    assert.equal(watches.at(-1), 'p3:chat:hidden');
    assert.equal(store.seenDone.p3, undefined, 'not seen while hidden');
    await settle();
    closed.length = 0;
    hidden = false;
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    await settle();
    assert.equal(watches.at(-1), 'p3:chat:hidden', 'a transcript watch never pauses: nothing to resume');
    assert.deepEqual(closed, ['p3']);
    assert.equal(store.seenDone.p3, 4);
  });

  it("follows the socket and herdr's link with the dot and the banner", async () => {
    store.wsConnected = true;
    await act(async () => setAppState({ ...fresh(), connected: false }));
    assert.equal($('#conn-dot')!.className, 'conn-dot');
    assert.equal($('#conn-dot')!.title, 'Reconnecting…');
    assert.equal($('#conn-dot')!.getAttribute('aria-label'), 'Reconnecting…', 'shown (style.css hides .connected): named as the connection');
    assert.equal($('#reconnect-banner')!.classList.contains('visible'), true);
    await act(async () => setAppState(fresh()));
    assert.equal($('#conn-dot')!.className, 'conn-dot connected');
    assert.equal($('#reconnect-banner')!.classList.contains('visible'), false);
    store.wsConnected = false;
    await act(async () => emit());
    assert.equal($('#reconnect-banner')!.classList.contains('visible'), true);
    store.wsConnected = true;
    await act(async () => emit());
  });

  it('watches a pane opened from a chat pane on its terminal from the start', async () => {
    await go('#/pane/p1');
    await answer('/api/panes/p1/transcript', transcript[0]); // claude's transcript: chat
    assert.equal(watches.at(-1), 'p1:chat');

    await go('#/pane/p2'); // a shell: terminal only
    await answer('/api/panes/p2/read?source=visible', read[1]);
    await answer('/api/panes/p2/transcript', { available: false });
    assert.ok($('.agent-drawer #terminal-output')!.style.display !== 'none', 'the terminal is shown');
    assert.deepEqual(watches.slice(watches.lastIndexOf('p1:chat') + 1).filter((w) => w.startsWith('p2:')), ['p2:terminal']);
  });

  it("a headless orchestrator's Desk watches its transcript only; its Stop and Clear go to /api/orchestrators/:name", async () => {
    const pilot = (running: boolean): AppState => {
      const s = fresh();
      s.orchestrators.push({ name: 'pilot', label: 'Pilot', paneId: running ? 'hl:pilot' : null, agents: [], todos: [],
        headless: { status: running ? 'idle' : 'stopped', completionSeq: 0, pending: null, usage: null, warnings: [], model: '', activeModel: '', models: [], compact: null } });
      return s;
    };
    await act(async () => push!({ type: 'state', state: pilot(true) }));
    await go('#/desk/pilot');
    assert.equal(reads('hl%3Apilot'), 0, 'no terminal to read');
    assert.equal(watches.at(-1), 'hl:pilot:chat');
    await answer('GET /api/panes/hl%3Apilot/transcript', { available: false });
    assert.equal($('#chat-log')!.textContent, 'No messages yet.');

    await deskAction('stop');
    await click($('#modal-root #cf-ok'));
    await answer('POST /api/orchestrators/pilot/stop', { ok: true });
    await act(async () => push!({ type: 'state', state: pilot(false) }));
    await settle();
    assert.ok($('#screen #screen-desk-stopped #btn-desk-start'), 'stopped, the Desk stays');

    await act(async () => push!({ type: 'state', state: pilot(true) }));
    await settle();
    await deskAction('clear');
    await click($('#modal-root #cf-ok'));
    await answer('POST /api/orchestrators/pilot/clear', { ok: true, paneId: 'hl:pilot', name: 'pilot' });
    assert.equal(location.hash, '#/desk/pilot');
    assert.equal(store.view.activePaneId, 'hl:pilot');
  });

  it("draws the PC sidebar on a wide screen only, before the shell's elements, which stay as it comes and goes", async () => {
    await go(BASE);
    const shell = (): Array<HTMLElement | null> => ['#topbar', '#reconnect-banner', '#screen'].map($);
    const before = shell();
    const desk = $('#screen-desk-stopped');
    assert.ok(desk && !$('#sidebar'), 'no sidebar');
    await setWide(true);
    assert.ok($('#app > #sidebar')!.nextElementSibling === before[0], 'first in #app, before #topbar');
    assert.ok($('#sidebar [data-desk="personal"]'), 'its Desks');
    await setWide(false);
    assert.ok(!$('#sidebar'), 'no sidebar');
    await setWide(true); // and the 401 below goes to the token screen with it wide
    assert.ok(shell().every((el, i) => el === before[i]), '#topbar, #reconnect-banner and #screen are the same elements');
    assert.ok($('#screen-desk-stopped') === desk, 'the screen on show stays');
  });

  it("on a PC a running Desk's chat takes the width (no right pane); a worker's name in its chat filters it to its topic, Escape shows all", async () => {
    await act(async () => push!({ type: 'state', state: fresh() }));
    await go('#/desk/personal');
    await answer('/api/panes/hl%3Apersonal/transcript', { ...transcript[0], items: [{ kind: 'user', text: '[yoicks] w-review: working → done', sidechain: false, ts: null }] });
    const shell = ['#topbar', '#reconnect-banner', '#screen'].map($);
    const name = (): HTMLElement | null => $('#screen #chat-log .chat-notice-agent[data-agent="w-review"]');
    const sent = reqs.length;
    assert.ok(!$('#activity-pane'), 'no right pane');
    await click(name());
    assert.deepEqual(store.topic, { desk: 'personal', slug: 'w-review' }, 'its topic');
    assert.ok(reqs.slice(sent).every((q) => !q.url.endsWith('/focus')), 'not herdr');
    await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); });
    assert.equal(store.topic, null, 'Escape shows all of it');
    assert.ok(['#topbar', '#reconnect-banner', '#screen'].map($).every((el, i) => el === shell[i]), 'the shell\'s elements stay');
    await go(BASE);
  });

  it('a 401 shows the token screen with its message, without the topbar or the banner (or the PC sidebar)', async () => {
    await go(BASE);
    assert.ok($('#sidebar'), 'wide, from the test before');
    store.wsConnected = false;
    await act(async () => emit()); // the link is down
    assert.equal($('#reconnect-banner')!.classList.contains('visible'), true);
    void apiGet('/api/state').catch(() => {}); // any request
    await answer('GET /api/state', {}, 401);
    assert.equal($('#screen #screen-login .login-subtitle')!.textContent, 'Session expired or token invalid. Please enter your token.');
    assert.equal(localStorage.getItem('herdr_token'), null);
    assert.equal($('#topbar')!.style.display, 'none');
    assert.equal($('#reconnect-banner')!.classList.contains('visible'), false);
    assert.ok(!$('#sidebar'), 'no sidebar over the token screen');
  });
});
