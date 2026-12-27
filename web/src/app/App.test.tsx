// @vitest-environment happy-dom
// The shell (app/App.tsx) as main.tsx starts it, over index.html's first paint, with a token stored:
// routing end to end over the real screens, the agent actions, the SW's navigate message,
// visibilitychange, the viewport, the dot and the banner. A fake bridge and socket. The tests run
// in order on one started app: each goes from where the one before left it.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { act, StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, it, onTestFinished, vi } from 'vitest';
import { fakeAudio } from '../../test/audio.ts';
import { holdBridge } from '../../test/bridge.ts';
import { config, read, state as recorded, transcript } from '../../test/contract.gen.ts';
import { fakeMedia, mantine, settle } from '../../test/render.ts'; // and the act environment (settle: on the fake timers)
import { item } from '../../test/rows.ts';
import { answerAll } from '../../test/shell.ts';
import { closeDeskDrawer } from '../desk/DeskDrawer.tsx';
import { apiGet } from '../shared/api.ts';
import { DESKTOP_QUERY } from '../shared/composer-keys.ts';
import { clearToasts, getToasts } from '../shared/notify.ts';
import { setAppState, setTopic, store } from '../shared/store.ts';
import { WIDE_QUERY } from '../theme.ts';
import type { AppState, OrchestratorView, WsMessage } from '../types.ts';
import { App, start } from './App.tsx';
import { prefetchScreens } from './lazy.tsx';
import { previewImage } from './Modals.tsx';
import { openAgent, openAgentNamed } from './nav.ts';

// The socket: the shell's message handler (the first to subscribe; pane views come later), and each
// watch sent (the pane, its mode, hidden).
const watches: string[] = [];
let push: ((msg: WsMessage) => void) | null = null;
vi.mock('../shared/ws.ts', () => ({
  onWsMessage: (fn: (msg: WsMessage) => void) => {
    push ??= fn;
    return () => {};
  },
  wsConnect: () => {},
  wsSendWatch: () => {
    watches.push(`${store.view.activePaneId}:${store.view.paneViewMode}${document.hidden ? ':hidden' : ''}`);
  },
}));

const reqs = holdBridge();
// A phone's width until a test says otherwise: no PC sidebar.
const setWide = fakeMedia(WIDE_QUERY, false);
const answer = (match: string, body: unknown, status?: number): Promise<void> => answerAll(reqs, match, body, status);
// a view's first look at a Claude pane (opened on its chat): its transcript's GET
const transcripts = (paneId: string): number =>
  reqs.filter((q) => q.url === `/api/panes/${encodeURIComponent(paneId)}/transcript`).length;

const go = async (hash: string): Promise<void> => {
  location.hash = hash;
  await settle();
};
// read afresh: an assert on location.hash narrows it for TS, which a navigation since then changed
const hash = (): string => location.hash;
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
const click = async (el: Element | null): Promise<void> => {
  assert.ok(el, 'nothing to click');
  await act(async () => {
    (el as HTMLElement).click();
  });
  await settle();
};
const $ = (sel: string): HTMLElement | null => document.querySelector<HTMLElement>(sel);
/** Escape keyed on `el` (the focused element by default), and what it set off. */
const esc = async (
  el: Element = document.activeElement ?? document.body,
  init: KeyboardEventInit = {},
): Promise<void> => {
  await act(async () => {
    el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, ...init }));
  });
  await settle();
};
/** A running Desk's Clear, Stop (each confirmed) or Reload rules: its status bar's ⋮, then the item. */
const deskAction = async (item: 'clear' | 'stop' | 'reload'): Promise<void> => {
  await click($('#btn-desk-menu'));
  await click($(`#hm-${item}`));
  if (item !== 'reload') await click($('#modal-root #cf-ok'));
};
/** A pane's Clear or Stop, confirmed: its drawer's ⋮, then the item. */
const agentAction = async (item: 'clear' | 'stop'): Promise<void> => {
  await click($('#btn-agent-menu'));
  await click($(`#am-${item}`));
  await click($('#modal-root #cf-ok'));
};
/** BASE, fresh() pushed there, then `id`'s drawer opened over it. */
const overBase = async (id: string): Promise<void> => {
  await go(BASE);
  await pushState();
  await go(`#/pane/${id}`);
};
/** The drawer closed back to `hash`. */
const closedTo = (hash: string): void => {
  assert.equal(location.hash, hash);
  assert.ok(!$('.agent-drawer #screen-pane'), 'the drawer closed');
};
/** Where the app is: its hash, the pane on show, and the screen under any overlay (a running Desk's, a stopped one's). */
const where = (): [string, string | null, string] => [
  location.hash,
  store.view.activePaneId,
  $('#screen #screen-pane.screen-desk') ? 'desk' : $('#screen #screen-desk-stopped') ? 'stopped' : 'other',
];
/** happy-dom's replace() adds an entry, as assign() does: a browser's, in place (its hashchange at once). */
const browserReplace = () =>
  vi.spyOn(location, 'replace').mockImplementation((url: string | URL) => {
    const oldURL = location.href;
    history.replaceState(history.state, '', String(url));
    dispatchEvent(new HashChangeEvent('hashchange', { oldURL, newURL: location.href }));
  });
/** ⚙, on a Desk: a phone's at its drawer of Desks' rail (the drawer opened first), a PC's at its sidebar's. */
const gear = async (): Promise<void> => {
  if (!$('#btn-settings')) await click($('#topbar-left #btn-desks'));
  await click($('#btn-settings'));
};
/** "personal" runs (hl:personal); "work" doesn't, its account running p1, p3, p6 and p7 */
const fresh = (): AppState => {
  const s = structuredClone(recorded);
  s.orchestrators[1].agents = ['p1', 'p3', 'p6', 'p7'];
  return s;
};
/** fresh() with "personal"'s child gone (its pane null). */
const personalGone = (): AppState => {
  const s = fresh();
  s.orchestrators[0].paneId = null;
  return s;
};
const pushState = (s: AppState = fresh()): Promise<void> => act(async () => push!({ type: 'state', state: s }));
/** A State pushed, and the route it set off. */
const pushSettled = async (s?: AppState): Promise<void> => {
  await pushState(s);
  await settle();
};
/** `s` pushed, then the Desk `name` opened. */
const showDesk = async (name: string, s?: AppState): Promise<void> => {
  await pushState(s);
  await go(`#/desk/${name}`);
};
/** "personal"'s Clear confirmed, then Settings opened over it (its POST waits for the test). */
const clearUnderSettings = async (): Promise<void> => {
  await showDesk('personal');
  await deskAction('clear');
  await gear();
};
/** The SW's navigate message (a notification's click). */
const swNavigate = async (url: string): Promise<void> => {
  await act(async () => {
    sw.dispatchEvent(new MessageEvent('message', { data: { type: 'navigate', url } }));
  });
  await settle();
};
const toastTitles = (): string[] => getToasts().map((t) => t.title);

// The page outside a browser: the visual viewport, a secure context with a service worker
// (its messages, and the OS notifications it shows), the page's visibility.
const vv = Object.assign(new EventTarget(), { width: 390, height: 700, scale: 1 });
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

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
});
afterEach(async () => {
  // a drawer of Desks a test left open (shown again by a Back onto its entry): closed, its entry taken back off
  if ($('[data-desk-drawer]')) {
    closeDeskDrawer();
    await settle();
  }
  vi.restoreAllMocks();
  vi.useRealTimers();
  clearToasts();
});

// the lazy screens (app/lazy.tsx) loaded, as the app has them a moment after it starts: drawn at once
beforeAll(() => prefetchScreens());

describe('App', () => {
  it("draws over index.html's first paint; until the first State the screen is empty, then a fresh open lands on the Desk used last", async () => {
    const html = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../../index.html'), 'utf8');
    document.body.innerHTML = html.slice(html.indexOf('<body>') + '<body>'.length, html.indexOf('<script'));
    localStorage.setItem('herdr_token', 't');
    localStorage.setItem('herdr_home', 'work');
    history.replaceState(null, '', '/');
    const replace = vi.spyOn(location, 'replace');
    start();
    await act(async () => {
      createRoot(document.getElementById('app')!).render(<StrictMode>{mantine(<App />)}</StrictMode>);
    });

    assert.deepEqual(
      ['#topbar', '#screen', '#toast-container'].map((sel) => document.querySelectorAll(sel).length),
      [1, 1, 1],
      'one each',
    );
    assert.deepEqual(
      [
        $('#topbar')!.style.display,
        $('#topbar-title')!.textContent,
        $('#screen')!.childElementCount,
        $('#conn-dot')!.title,
      ],
      ['', 'Yoicks', 0, 'Disconnected'],
      'the topbar over an empty screen',
    );
    assert.equal(
      $('#reconnect-banner')!.classList.contains('visible'),
      false,
      'no banner before the first link change',
    );

    const s = fresh();
    s.orchestrators[1].paneId = 'hl:work'; // both run: "work", used last, wins over the first
    s.orchestrators[1].headless.status = 'idle';
    store.wsConnected = true;
    await answer('GET /api/state', s);
    assert.deepEqual(
      replace.mock.calls.map((c) => c[0]),
      ['#/desk/work'],
    );
    assert.deepEqual(where(), ['#/desk/work', 'hl:work', 'desk']);
    assert.ok($('#topbar-left #btn-desks'), "the Desk's topbar: its square, its drawer of Desks");
    assert.deepEqual([$('#conn-dot')!.className, $('#conn-dot')!.title], ['conn-dot connected', 'Connected']);
  });

  it('keeps --app-height at the visual viewport height: the keyboard shrinks it, a pinch zoom does not', async () => {
    const height = () => document.documentElement.style.getPropertyValue('--app-height');
    assert.equal(height(), '700px');
    vv.height = 512; // the keyboard
    vv.dispatchEvent(new Event('resize'));
    assert.equal(height(), '512px');
    Object.assign(vv, { width: 195, height: 256, scale: 2 }); // zoomed in: the same screen shows half as many CSS px
    vv.dispatchEvent(new Event('resize'));
    assert.equal(height(), '512px');
    Object.assign(vv, { width: 390, height: 700, scale: 1 });
    vv.dispatchEvent(new Event('resize'));
  });

  it("marks the root while a phone's keyboard is up: not for a browser's bar, a turn or a PC's lower window", async () => {
    const at = (width: number, height: number): boolean => {
      Object.assign(vv, { width, height });
      vv.dispatchEvent(new Event('resize'));
      return document.documentElement.hasAttribute('data-keyboard');
    };
    const setPc = fakeMedia(DESKTOP_QUERY, false);
    assert.deepEqual(
      [at(390, 640), at(390, 420), at(390, 700), at(700, 390)],
      [false, true, false, false],
      'a bar, the keyboard, gone, turned',
    );
    at(390, 700);
    assert.deepEqual(
      [at(390, 420), at(700, 200), at(620, 200), at(620, 390)],
      [true, true, true, false],
      'the keyboard, turned under it, made narrower under it, gone',
    );
    at(390, 700);
    await setPc(true); // as happy-dom has it, for the tests after this one too
    assert.equal(at(390, 420), false, 'a PC');
    at(390, 700);
  });

  it("opens an orchestrator's pane as its Desk, kept as the Desk used last", async () => {
    await go('#/pane/hl%3Apersonal');
    assert.deepEqual(where(), ['#/desk/personal', 'hl:personal', 'desk']);
    assert.equal(localStorage.getItem('herdr_home'), 'personal');
  });

  it("a pane opens from a Desk's drawer of Desks in a drawer over the Desk, which stays as it is, and closes back to it when the pane goes", async () => {
    await pushState();
    await go(BASE);
    await click($('#topbar-left #btn-desks'));
    const desk = $('#screen #screen-desk-stopped');
    await click($('[data-desk-drawer] .agent-row[data-pane-id="p1"]')); // its menu
    await click($('[data-agent-more="p1"] [data-action="show"]')); // Open
    assert.equal(location.hash, '#/pane/p1');
    assert.ok(
      !$('[data-desk-drawer]') && $('#modal-root .agent-drawer #screen-pane'),
      'the drawer of Desks closed, the pane in the drawer',
    );
    history.back();
    await settle();
    assert.ok(hash() === BASE && !$('.agent-drawer #screen-pane'));
    assert.ok(
      $('[data-desk-drawer]') && $('#screen #screen-desk-stopped') === desk,
      'Back onto its entry: the drawer of Desks it was opened from, over the same Desk',
    );
    await click($('#btn-desk-drawer-close'));
    assert.ok(!$('[data-desk-drawer]') && hash() === BASE);
    // opened over it (a sidebar row, a notification): in the entry the one before left ahead
    await go('#/pane/p1');
    const opened = history.length;
    assert.ok($('#modal-root .agent-drawer #screen-pane'), 'the pane, in the drawer');
    assert.ok($('#screen #screen-desk-stopped') === desk, 'the Desk under it, the same element');
    assert.ok(document.activeElement === $('.agent-drawer-head'), 'the focus starts on its header, not on ✕');
    assert.equal(store.view.activePaneId, 'p1');
    const inert = (sel: string): boolean => $(sel)!.hasAttribute('inert');
    assert.ok(inert('#screen') && inert('#topbar') && inert('#reconnect-banner'), 'the screen under it out of reach');
    await act(async () => push!({ type: 'pane_gone', paneId: 'p1' }));
    await settle();
    assert.deepEqual(toastTitles(), ['Pane closed']);
    closedTo(BASE);
    assert.ok($('#screen #screen-desk-stopped') === desk, 'back on the same Desk');
    assert.ok(!$('#screen')!.hasAttribute('inert') && !$('#topbar')!.hasAttribute('inert'));
    assert.equal(history.length, opened, 'the close went back: no entry left over');
  });

  it("titles a drawer by herdr's name for its agent, else by the agent kind, with the location beside and its purpose under them", async () => {
    await overBase('p3');
    assert.equal(
      $('.agent-drawer-head .topbar-title')!.textContent,
      'w-review· repo-wt-feat / featレビューの指摘を直す',
    );
    assert.equal($('.agent-drawer-head .title-purpose')!.title, 'レビューの指摘を直す', 'all of it on hover');
    const was = store.appState!;
    const s = structuredClone(was);
    s.workspaces.flatMap((w) => w.tabs).find((t) => t.panes.some((p) => p.paneId === 'p3'))!.label = 'w-review';
    await pushState(s);
    assert.equal(
      $('.agent-drawer-head .topbar-title')!.textContent,
      'w-review· repo-wt-featレビューの指摘を直す',
      'a tab labelled by the name: not again',
    );
    s.purposes = {};
    await pushState(structuredClone(s));
    assert.equal($('.agent-drawer-head .topbar-title')!.textContent, 'w-review· repo-wt-feat', 'no purpose: the name');
    await pushState(was);
    await overBase('p7');
    assert.equal($('.agent-drawer-head .topbar-title')!.textContent, 'codex· repo / 2');
  });

  it("a pane gone under an image preview closes both: the preview's entry, then the drawer's", async () => {
    await overBase('p1');
    await act(async () => previewImage('data:image/png;base64,AA==', 'shot'));
    assert.ok($('#modal-root .image-preview'));
    await act(async () => push!({ type: 'pane_gone', paneId: 'p1' }));
    await settle(50);
    assert.equal(location.hash, BASE);
    assert.ok(!$('#modal-root .image-preview') && !$('.agent-drawer #screen-pane'));

    // the preview closed by hand, its Back still under way, as the pane goes: one Back each, no further.
    // A browser's Back lands a task later (happy-dom's at once).
    const realBack = history.back.bind(history);
    vi.spyOn(history, 'back').mockImplementation(() => {
      setTimeout(realBack, 0);
    });
    await overBase('p1');
    await act(async () => previewImage('data:image/png;base64,AA==', 'shot'));
    await act(async () => {
      $('#modal-root .image-preview-close')!.click();
      push!({ type: 'pane_gone', paneId: 'p1' });
    });
    await settle(50);
    assert.equal(location.hash, BASE);
    assert.ok(!$('#modal-root .image-preview') && !$('.agent-drawer #screen-pane'));
  });

  it('leaves a pane a State no longer has', async () => {
    await overBase('p2');
    assert.ok($('.agent-drawer #screen-pane'));
    const s = fresh();
    s.workspaces[0].tabs[1].panes = s.workspaces[0].tabs[1].panes.filter((p) => p.paneId !== 'p2');
    s.orchestrators[1].paneId = 'hl:work';
    s.orchestrators[1].headless.status = 'idle';
    await pushState(s);
    await pushSettled(s); // a second State before the close lands says nothing again
    assert.deepEqual(toastTitles(), ['Pane closed']);
    assert.equal(location.hash, BASE);
  });

  it('opens a pane over a Desk, whose view waits under it; closing goes back to the Desk as it was, its view going on', async () => {
    await showDesk('personal');
    await answer('/api/panes/hl%3Apersonal/transcript', transcript[0]);
    const desk = $('#screen #screen-pane.screen-desk');
    const log = $('#screen #chat-log');
    const deskLooks = transcripts('hl:personal');
    const watched = watches.length;
    await go('#/pane/p1');
    assert.equal(
      watches[watched],
      'p1:chat',
      'a Claude pane: its chat from the first watch (no screen read for nothing)',
    );
    await answer('/api/panes/p1/transcript', transcript[0]);
    assert.ok($('#screen #screen-pane.screen-desk') === desk, 'the Desk under it, as it was');
    assert.ok($('.agent-drawer #screen-pane'));
    assert.equal(store.view.deskMode, false);
    assert.equal(watches.at(-1), 'p1:chat', 'the watch follows the drawer (a Claude pane: on its chat)');
    const close = $('#btn-drawer-close')!;
    await act(async () => {
      close.click();
      close.click();
    }); // a double tap goes back once
    await settle();
    closedTo('#/desk/personal');
    assert.ok(
      $('#screen #screen-pane.screen-desk') === desk && $('#screen #chat-log') === log,
      'the same Desk, the same chat: nothing drawn afresh',
    );
    assert.ok(log!.querySelectorAll('.chat-item').length > 0, 'its chat as it was, not emptied');
    assert.equal(transcripts('hl:personal'), deskLooks, 'no new view: nothing read again');
    assert.deepEqual(where(), ['#/desk/personal', 'hl:personal', 'desk']);
    assert.equal(watches.at(-1), 'hl:personal:chat', 'its watch back');
  });

  it('a Desk whose orchestrator stopped under the drawer is drawn afresh on close, its old view gone', async () => {
    await pushState();
    await go(BASE);
    await go('#/desk/personal');
    await answer('/api/panes/hl%3Apersonal/transcript', transcript[0]);
    await go('#/pane/p1');
    const s = personalGone();
    s.orchestrators[0].headless.status = 'stopped';
    await pushState(s);
    const looks = transcripts('hl:personal');
    await click($('#btn-drawer-close'));
    assert.deepEqual(where(), ['#/desk/personal', null, 'stopped'], 'the stopped Desk, drawn afresh');
    assert.ok(!$('#screen #chat-log'));
    assert.ok(!watches.at(-1)!.startsWith('hl:personal:'), 'no watch for the gone pane');
    assert.equal(transcripts('hl:personal'), looks, 'the old view reads nothing');
  });

  it("agents opened one after another from a Desk's drawer of Desks, the sidebar, a [yoicks] notice and a notification: one drawer, its header the latest's; one Back closes it", async () => {
    browserReplace();
    await go(BASE);
    await click($('#topbar-left #btn-desks'));
    await click($('[data-desk-drawer] .agent-row[data-pane-id="p1"]')); // the drawer of Desks: the row's menu
    await click($('[data-agent-more="p1"] [data-action="show"]')); // its Open
    const before = history.length;
    await act(async () => openAgent('p2')); // the sidebar's (and Clear's)
    await settle();
    await act(async () => openAgentNamed('w-review')); // a [yoicks] notice's worker: p3
    await settle();
    await swNavigate('#/pane/p1'); // a notification
    await act(async () => openAgent('p3'));
    await settle();
    assert.equal(location.hash, '#/pane/p3');
    assert.equal(store.view.activePaneId, 'p3');
    const heads = document.querySelectorAll('.agent-drawer .agent-drawer-head');
    assert.equal(heads.length, 1, 'one header: none left over from the agents before');
    assert.equal(
      heads[0].querySelector('.topbar-title')!.textContent,
      'w-review· repo-wt-feat / featレビューの指摘を直す',
    );
    assert.equal(document.querySelectorAll('.agent-drawer #screen-pane').length, 1, 'one body');
    assert.equal(history.length, before, 'one entry: switched in place');
    history.back(); // the phone's Back: closes it, through none of the agents seen before
    await settle();
    closedTo(BASE);
    assert.ok(!$('.agent-drawer .agent-drawer-head'));
  });

  it('a pane opened afresh closes to the default Desk in its place', async () => {
    const replace = browserReplace();
    await openAfresh('#/pane/p2'); // not from a list or a Desk: an empty screen under it, no Desk's view beside the drawer's
    assert.ok($('.agent-drawer #screen-pane') && $('#screen')!.childElementCount === 0, 'nothing under it');
    assert.equal($('#topbar-title')!.textContent, 'Yoicks');
    replace.mockClear();
    await click($('#btn-drawer-close'));
    assert.equal(replace.mock.calls[0]?.[0], '#/desk', 'in its place: #/desk, then the default Desk');
    assert.deepEqual(where(), [BASE, null, 'stopped'], 'the default Desk (the one used last), drawn');
    assert.ok(!$('.agent-drawer #screen-pane'));
  });

  it('Escape closes the drawer, but not while the ⋮ menu or a confirm is over it; it closes those', async () => {
    await overBase('p1');
    await click($('#btn-agent-menu'));
    assert.ok($('[data-menu-dropdown]'));
    await esc();
    assert.ok(
      !$('[data-menu-dropdown]') && $('.agent-drawer #screen-pane') && location.hash === '#/pane/p1',
      'only the menu closed',
    );
    await click($('#btn-agent-menu'));
    await click($('#am-stop'));
    assert.ok($('#modal-root #cf-ok'));
    await esc();
    assert.ok(
      !$('#modal-root #cf-ok') && $('.agent-drawer #screen-pane') && location.hash === '#/pane/p1',
      'only the confirm closed',
    );
    await esc(document.body, { isComposing: true });
    assert.equal(location.hash, '#/pane/p1', "an IME's Escape doesn't close it");
    await esc(document.body, { repeat: true });
    assert.equal(location.hash, '#/pane/p1', "a held key's repeat doesn't close it");
    const own = document.body.appendChild(document.createElement('button')); // as a row's stop confirm in the sidebar beside it
    own.dataset.ownEscape = '';
    await esc(own);
    own.remove();
    assert.equal(
      location.hash,
      '#/pane/p1',
      "an Escape that is another element's own (data-own-escape) doesn't close it",
    );
    await answer('/api/panes/p1/transcript', transcript[0]); // its chat: a message's own menu (chat/Message.tsx)
    const more = $('.agent-drawer #chat-log .chat-assistant [aria-label="Message actions"]')!;
    await click(more);
    assert.ok(
      $('[role="menu"] [data-action="raw"]') && more.getAttribute('aria-expanded') === 'true',
      "the message's menu",
    );
    await esc(more); // as it opens: the focus on its ⋮ yet, which Mantine's own Escape leaves alone
    assert.ok(
      more.getAttribute('aria-expanded') === 'false' && location.hash === '#/pane/p1',
      "only the message's menu closed",
    );
    await esc();
    closedTo(BASE);
  });

  it('on a PC, the rail’s + opens Settings on the form for one more Desk, in the drawer’s place; Escape closes it to the screen under both', async () => {
    browserReplace();
    await setWide(true);
    await overBase('p1');
    await click($('#sidebar #btn-desk-add'));
    assert.ok(
      location.hash === '#/settings' &&
        !$('.agent-drawer #screen-pane') &&
        $('#modal-root [data-settings-desk="+"][data-active]'),
      'Settings on one more Desk, in the drawer’s place',
    );
    await esc(document.body);
    assert.ok(hash() === BASE && !$('#screen-settings'), 'back to the screen the drawer was over');
    await setWide(false);
  });

  it('an Escape from ⋮ right after its menu opens closes the menu, not the drawer; the next one closes the drawer', async () => {
    await overBase('p1');
    await click($('#btn-agent-menu'));
    assert.ok($('[data-menu-dropdown]'));
    // Mantine moves the focus into the menu a moment after it opens (a timer): an Escape before that comes from ⋮,
    // which Mantine's own handler (the dropdown's) never sees (e2e M2.escape under load)
    await esc($('#btn-agent-menu')!);
    assert.ok(
      !$('[data-menu-dropdown]') && !!$('.agent-drawer #screen-pane') && location.hash === '#/pane/p1',
      'only the menu closed',
    );
    await esc();
    assert.equal(location.hash, BASE, 'the next Escape closes the drawer');
  });

  it("a stopped orchestrator's Desk has Start; its running Desk opens once the State shows it", async () => {
    const s = fresh(); // "work" stopped
    await showDesk('work', s);
    assert.deepEqual(where(), ['#/desk/work', null, 'stopped']);
    await click($('#btn-desk-start'));
    await answer('POST /api/orchestrators/work/start', { ok: true, paneId: 'p6' });
    assert.equal(($('#btn-desk-start') as HTMLButtonElement).disabled, true, 'starting until the State shows it');
    s.orchestrators[1].paneId = 'p6';
    await pushSettled(s);
    assert.deepEqual(where(), ['#/desk/work', 'p6', 'desk']);
  });

  it("a failed Start says so and frees the stopped Desk's button", async () => {
    await showDesk('work');
    await click($('#btn-desk-start'));
    await answer('POST /api/orchestrators/work/start', { error: { code: 'already_running', message: 'it runs' } }, 409);
    assert.deepEqual(toastTitles(), ['Could not start the orchestrator']);
    assert.equal(($('#btn-desk-start') as HTMLButtonElement).disabled, false);
  });

  it('a Clear that ends with no gap seen still lets go within 8s: a later exit shows the stopped Desk at once', async () => {
    await showDesk('personal');
    await act(async () => setTopic('personal', 'gone-with-it'));
    await deskAction('clear');
    await answer('POST /api/orchestrators/personal/clear', { ok: true, paneId: 'hl:personal', name: 'personal' });
    assert.equal(store.topic, null, 'its topic is gone with it');
    await act(async () => {
      vi.advanceTimersByTime(8_000);
    }); // running all along
    assert.equal(store.view.activePaneId, 'hl:personal');
    await pushSettled(personalGone()); // it exits later (not a Clear)
    assert.ok($('#screen #screen-desk-stopped'), 'no hold left over from the Clear');
  });

  it('a Desk whose orchestrator goes shows it stopped; a Clear holds for the replacement, up to 8s', async () => {
    await showDesk('personal');
    const s = personalGone(); // it exited (not a Clear): the stopped Desk at once
    await pushSettled(s);
    assert.deepEqual(where(), ['#/desk/personal', null, 'stopped']);
    s.orchestrators[0].paneId = 'hl:personal'; // started again (elsewhere): its running Desk
    await pushSettled(s);
    assert.equal(store.view.activePaneId, 'hl:personal');

    // a Clear: the gap while its child is replaced holds the Desk, which runs on once it is back
    await deskAction('clear');
    await pushState(s); // a push while the old child is still there
    s.orchestrators[0].paneId = null;
    await pushState(s);
    assert.deepEqual(where(), ['#/desk/personal', 'hl:personal', 'desk'], 'held through the gap');
    await answer('POST /api/orchestrators/personal/clear', { ok: true, paneId: 'hl:personal', name: 'personal' });
    s.orchestrators[0].paneId = 'hl:personal';
    await pushSettled(s);
    assert.deepEqual(where(), ['#/desk/personal', 'hl:personal', 'desk'], 'running again');

    // a Clear whose replacement never shows: the stopped Desk after 8s
    await deskAction('clear');
    s.orchestrators[0].paneId = null;
    await pushState(s);
    await act(async () => {
      vi.advanceTimersByTime(7_999);
    });
    assert.equal(store.view.activePaneId, 'hl:personal');
    assert.deepEqual(
      toastTitles().filter((t) => t === 'Orchestrator stopped'),
      [],
    );
    await act(async () => {
      vi.advanceTimersByTime(1);
    });
    assert.ok(toastTitles().includes('Orchestrator stopped'));
    await settle();
    assert.deepEqual(where(), ['#/desk/personal', null, 'stopped']);
    await answer('POST /api/orchestrators/personal/clear', { ok: true, paneId: 'hl:personal', name: 'personal' });
  });

  it('a stopped Desk that has never finished a turn says what a Desk is; one that has, only that it isn’t running', async () => {
    const s = fresh(); // "work": stopped, no turn yet
    await showDesk('work', s);
    assert.match(
      $('#screen-desk-stopped #desk-what')!.textContent!,
      /^A Desk is an orchestrator: a Claude Code session you talk to here/,
    );
    const ran = structuredClone(s);
    ran.orchestrators[1].headless.completionSeq = 3;
    await pushState(ran);
    assert.equal($('#desk-what'), null);
    assert.match($('#screen-desk-stopped')!.textContent!, /work is not running\.Start$/);
  });

  it('a State with no Desk shows what one is and Add a Desk, Settings in reach; the first Desk there is then opens', async () => {
    const none = fresh();
    none.orchestrators = [];
    await pushState(none);
    await go('#/desk/personal'); // a link to one that isn't there
    const screen = $('#screen #screen-no-desks');
    assert.ok(screen, 'no spinner');
    assert.match(
      screen!.textContent!,
      /^No Desks yetA Desk is an orchestrator: a Claude Code session you talk to here.*Add a Desk$/,
    );
    assert.equal($('#topbar-title')!.textContent, 'Yoicks');
    await pushState(structuredClone(none));
    assert.ok($('#screen #screen-no-desks') === screen, 'another State without one: the same screen, not drawn afresh');
    await click($('#btn-desk-add-first')); // Settings, on the form for one more
    assert.ok(
      location.hash === '#/settings' &&
        $('#modal-root [data-settings-desk="+"][aria-current]') &&
        $('#modal-root [data-desk-editor=""]') === null,
    );
    await answer('GET /api/config', config);
    assert.ok($('#modal-root [data-desk-editor=""]'));
    await click($('#modal-root #btn-settings-close'));
    await click($('#topbar-right #btn-settings'));
    assert.equal(location.hash, '#/settings');
    assert.ok($('#modal-root #screen-settings'));
    await click($('#modal-root #btn-settings-close'));
    assert.ok($('#screen #screen-no-desks') && hash() === '#/desk');
    await setWide(true);
    assert.ok($('#sidebar #btn-desk-add') && $('#sidebar #btn-settings') && $('#screen #screen-no-desks'));
    await setWide(false);
    // one is added and the bridge takes it up: a Desk opens (the one used last here, else the first running)
    await pushSettled();
    assert.match(location.hash, /^#\/desk\/(personal|work)$/);
    assert.ok(!$('#screen-no-desks') && ($('#screen #screen-pane') || $('#screen #screen-desk-stopped')));
  });

  it("a Desk's failing schedules are on its warning line, whose Open is their sheet; ✕ closes it back to the Desk; Settings has them too, under the sheet", async () => {
    await showDesk('personal');
    await click($('#desk-warnings [data-kind=schedules] [data-action=schedules]')); // the recorded reviews' check failed
    await answer('GET /api/config', config);
    assert.equal($('#modal-root .schedules-sheet .settings-sheet-title')!.textContent, 'Schedules · Personal');
    assert.equal(location.hash, '#/desk/personal', 'no route of its own');
    await click($('#btn-schedules-close'));
    assert.ok(!$('.schedules-sheet'));
    assert.equal(store.view.activePaneId, 'hl:personal');
    // ⚙: Settings on the Desk on screen, its schedules a row there; their sheet over it, which Escape closes alone
    await gear();
    await answer('GET /api/config', config);
    await click($('#modal-root [data-action=schedules]'));
    await answer('GET /api/config', config);
    assert.ok($('.schedules-sheet') && hash() === '#/settings');
    await esc(document.body);
    assert.ok(
      !$('.schedules-sheet') && $('#modal-root #screen-settings') && hash() === '#/settings',
      'Settings stays under it',
    );
    await esc(document.body);
    assert.ok(!$('#screen-settings') && location.hash === '#/desk/personal', "then Escape is Settings'");
  });

  it("a Desk's Clear says what goes and what stays, the same wherever it is asked for", async () => {
    await showDesk('personal');
    const refused = { kind: 'assistant', text: 'API Error: flagged', refused: true, sidechain: false, ts: null };
    await answer('/api/panes/hl%3Apersonal/transcript', { ...transcript[0], items: [refused] });
    const before = reqs.length;
    const said = async (ask: () => Promise<void>): Promise<string> => {
      await ask();
      const text = $('#modal-root .mantine-Modal-content')!.textContent!;
      await click($('#modal-root #cf-cancel'));
      return text;
    };
    const menu = await said(async () => {
      await click($('#btn-desk-menu'));
      await click($('#hm-clear'));
    });
    assert.match(
      menu,
      /Gone from the app:.*messages and topics.*search.*remembers.*put off.*finish.*Stays:.*to-dos, schedules.*30 days.*Compact….*Go back/,
    );
    assert.equal(await said(() => click($('#chat-log [data-action=stopped-clear]'))), menu);
    const typed = async (): Promise<void> => {
      await act(async () => {
        const field = $('#pane-input') as HTMLTextAreaElement;
        field.value = '/clear';
        field.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await click($('#btn-send-enter'));
    };
    assert.equal(await said(typed), menu);
    assert.deepEqual(
      reqs.slice(before).filter((q) => /personal\/(clear|send)$/.test(q.url)),
      [],
    );
    await go('#/desk/work'); // the next test opens it anew
  });

  it("a message's Go back to before this… asks first, then holds the Desk through the gap; a refusal says why", async () => {
    const s = fresh();
    await showDesk('personal', s);
    const said = (text: string, id: string) => ({ kind: 'user', text, id, sidechain: false, ts: null });
    await answer('/api/panes/hl%3Apersonal/transcript', {
      ...transcript[0],
      items: [said('one', 'u1'), said('two', 'u2')],
    });
    const goBack = async (): Promise<void> => {
      await act(async () => {
        const el = [...document.querySelectorAll('#chat-log .chat-user')].at(-1)!;
        el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 5, clientY: 5 }));
      });
      await click($('#modal-root [data-action=go-back]'));
    };
    const asked = () => reqs.filter((q) => q.url.endsWith('/rewind')).map((q) => q.body);
    await goBack();
    assert.match(
      $('#modal-root')!.textContent!,
      /everything after it leave the conversation.*stays recorded on the PC/,
    );
    await click($('#modal-root #cf-cancel'));
    assert.deepEqual(asked(), []);
    await goBack();
    await click($('#modal-root #cf-ok'));
    assert.deepEqual(asked(), [{ message: 'u2' }]);
    s.orchestrators[0].paneId = null;
    await pushState(s);
    assert.deepEqual(where(), ['#/desk/personal', 'hl:personal', 'desk'], 'held through the gap');
    s.orchestrators[0].paneId = 'hl:personal';
    await pushSettled(s);
    watches.length = 0;
    await act(async () => setTopic('personal', 'begun-after-it'));
    await answer('POST /api/orchestrators/personal/rewind', { ok: true });
    assert.equal(store.topic, null, 'the chat shows everything');
    assert.deepEqual(watches, ['hl:personal:chat'], 'the chat of its new session, at once');
    assert.ok(toastTitles().includes('Went back'));
    const field = $('#pane-input');
    await goBack();
    await click($('#modal-root #cf-ok'));
    await answer(
      'POST /api/orchestrators/personal/rewind',
      { error: { code: 'rewind_failed', message: 'nothing was said before that message' } },
      409,
    );
    assert.ok(toastTitles().includes('Could not go back'));
    assert.equal($('#pane-input'), field, 'the same composer: an image attached stays');
    await goBack();
    await go('#/desk/work');
    assert.ok(!$('#modal-root #cf-ok'), 'left for another Desk: the question goes too');
    await go('#/desk/personal');
    assert.deepEqual(where(), ['#/desk/personal', 'hl:personal', 'desk']);
  });

  it("Settings opens a Desk's Rules sheet, whose Reload holds the Desk through the gap, as a Clear; ⋮'s Reload rules too, and a refusal says so", async () => {
    const s = fresh();
    s.orchestrators[0].headless.rulesStale = true; // its child runs on rules from before a save
    await showDesk('personal', s);
    const rules = { local: 'Answer briefly.\n', rev: 'r1', editable: true, builtin: '# Orchestrator rules\n' };
    await gear(); // Settings, on the Desk on screen
    await click($('#modal-root [data-action=rules]'));
    await answer('GET /api/orchestrators/personal/rules', rules);
    assert.equal(location.hash, '#/settings', 'no route of its own: over Settings');
    await click($('#modal-root #rules-reload'));
    assert.ok(!$('#rules-input') && $('#modal-root #screen-settings'), 'the sheet closes, Settings stays');
    await click($('#modal-root #btn-settings-close'));
    s.orchestrators[0].paneId = null; // its child ends…
    await pushState(s);
    assert.deepEqual(where(), ['#/desk/personal', 'hl:personal', 'desk'], 'held through the gap');
    await answer('POST /api/orchestrators/personal/reload', { ok: true });
    s.orchestrators[0].paneId = 'hl:personal'; // …and is back, on the same session
    s.orchestrators[0].headless.rulesStale = false;
    await pushSettled(s);
    assert.deepEqual(where(), ['#/desk/personal', 'hl:personal', 'desk']);
    assert.ok(toastTitles().includes('Rules reloaded'));

    // the bridge refuses (its turn only just ended): said, and the Desk runs on
    s.orchestrators[0].headless.rulesStale = true;
    await pushState(s);
    await deskAction('reload');
    await answer(
      'POST /api/orchestrators/personal/reload',
      { error: { code: 'busy', message: 'its turn has only just ended: reload its rules in a moment' } },
      409,
    );
    assert.ok(toastTitles().includes('Reload failed'));
    assert.deepEqual(where(), ['#/desk/personal', 'hl:personal', 'desk']);

    // a failure that comes once another Desk is on show leaves that Desk's screen alone
    await deskAction('reload');
    await go('#/desk/work');
    await answer('POST /api/orchestrators/personal/reload', { error: { code: 'busy', message: 'it is working' } }, 409);
    assert.deepEqual(where(), ['#/desk/work', null, 'stopped'], 'the other Desk, as it was');

    // …and one that comes after a Clear of the same Desk began leaves that Clear's hold
    await go('#/desk/personal');
    await deskAction('reload');
    await deskAction('clear');
    s.orchestrators[0].paneId = null; // the Clear's gap
    await pushState(s);
    await answer(
      'POST /api/orchestrators/personal/reload',
      { error: { code: 'not_running', message: "orchestrator personal isn't running" } },
      409,
    );
    assert.deepEqual(where(), ['#/desk/personal', 'hl:personal', 'desk'], 'still held for the Clear');
    await answer('POST /api/orchestrators/personal/clear', { ok: true, paneId: 'hl:personal', name: 'personal' });
    s.orchestrators[0].paneId = 'hl:personal';
    await pushSettled(s);
  });

  it('Stop goes back to the Desk the pane came from; Clear goes to the new pane', async () => {
    await overBase('p3');
    await agentAction('stop');
    await answer('DELETE /api/panes/p3', { ok: true });
    assert.deepEqual(toastTitles(), ['Stopped']);
    assert.equal(location.hash, BASE);

    await go('#/pane/p1');
    await agentAction('clear');
    await answer('POST /api/agents/p1/clear', { ok: true, paneId: 'p8' });
    assert.equal(location.hash, '#/pane/p8');
  });

  it("a Clear whose old pane goes before it answers opens the new pane, saying nothing of the old one's going", async () => {
    await overBase('p1');
    await agentAction('clear');
    await act(async () => push!({ type: 'pane_gone', paneId: 'p1' })); // herdr closed it first
    const s = fresh();
    s.workspaces[0].tabs[0].panes = s.workspaces[0].tabs[0].panes.filter((p) => p.paneId !== 'p1');
    await pushSettled(s);
    assert.equal(location.hash, '#/pane/p1', 'held for the new pane');
    await answer('POST /api/agents/p1/clear', { ok: true, paneId: 'p8' });
    assert.equal(location.hash, '#/pane/p8');
    assert.deepEqual(toastTitles(), ['Cleared']);
  });

  it('a Clear answered while its drawer is closing (its Back under way) opens nothing', async () => {
    await overBase('p1');
    await agentAction('clear');
    const realBack = history.back.bind(history);
    let land = (): void => {};
    const later = vi.spyOn(history, 'back').mockImplementation(() => {
      land = realBack;
    });
    await click($('#btn-drawer-close')); // its Back not landed yet
    await answer('POST /api/agents/p1/clear', { ok: true, paneId: 'p8' });
    later.mockRestore();
    await act(async () => land());
    await settle();
    closedTo(BASE);
  });

  it("a Stop answered after another pane opened leaves that pane's drawer open", async () => {
    await overBase('p3');
    await agentAction('stop');
    await go('#/pane/p1'); // before the DELETE answers
    await answer('DELETE /api/panes/p3', { ok: true });
    assert.equal(location.hash, '#/pane/p1');
    assert.ok($('.agent-drawer #screen-pane'));
  });

  it("a phone's Desk has its square and Needs you in its topbar, both its drawer of Desks; on a PC its column in the sidebar has them, and the topbar is the Desk's header", async () => {
    const s = fresh();
    s.orchestrators[0].todos = [item('t1', 'Review the PR')];
    s.orchestrators[0].schedules = []; // none failing: no warning line
    await showDesk('personal', s);
    await answer('/api/panes/hl%3Apersonal/transcript', transcript[0]); // its chat on show: its topics
    const bar = (): string =>
      [
        '#sidebar',
        '#topbar-left #btn-desks',
        '#topbar-right [data-action="needs"]',
        '#desk-status #btn-desk-menu',
        '#topbar-right #btn-desk-menu',
        '#topbar #btn-settings',
        '#topbar #conn-dot',
        '#sidebar #btn-settings',
        '#sidebar #conn-dot',
      ]
        .map((sel) => ($(sel) ? 1 : 0))
        .join('');
    const marked = (): string | undefined => $('#desk-rail [aria-current="page"]')?.dataset.desk;
    assert.equal(
      bar(),
      '011100100',
      'a phone: no sidebar; its square and Needs you in the topbar, ⋮ on its bar; the dot in the topbar, ⚙ in its drawer',
    );
    assert.ok(
      !$('#topics-pane') && $('#topbar-right [data-action="topics-sheet"]'),
      "a phone: no right pane, its topbar's Topics in its place",
    );
    await click($('#topbar-right [data-action="needs"]'));
    assert.ok(
      $('[data-desk-drawer] #desk-rail #btn-settings') &&
        $('[data-desk-drawer] #desk-rail .conn-dot') &&
        !$('[data-desk-drawer] #conn-dot'),
      "its drawer: the rail, ⚙ and the connection's dot at its bottom (the topbar's keeps the id)",
    );
    await click($('#btn-desk-drawer-close'));
    await setWide(true);
    assert.equal(
      bar(),
      '100010011',
      "a PC: the sidebar, ⚙ and the dot in its rail; the topbar the Desk's header, its ⋮ there; no square nor Needs you in it",
    );
    assert.ok(!$('#desk-status'), 'no bar under it (no warnings)');
    assert.ok(
      $('#sidebar > #desk-panel #desk-panel-name')?.textContent === 'Personal' && marked() === 'personal',
      "the sidebar's column: the Desk on show",
    );
    assert.ok(!$('#screen #desk-panel'), 'nothing beside the Desk in #screen');
    assert.ok(
      $('#app > #topics-pane') && !$('#topbar [data-action="topics"]') && !$('#topbar [data-action="topics-sheet"]'),
      "its topics in the right pane, no Topics ▾ nor a phone's Topics",
    );
    // in front of it, Settings or an agent's drawer: the Desk under them stays the sidebar's
    await go('#/settings');
    assert.ok(marked() === 'personal' && $('#desk-panel-name')?.textContent === 'Personal', 'under Settings');
    await go('#/desk/personal');
    await go('#/pane/p3');
    assert.ok(marked() === 'personal' && $('#desk-panel-name')?.textContent === 'Personal', 'under a drawer');
    assert.ok($('#app > #topics-pane')?.inert, 'its topics under the drawer too, out of reach');
    const actions = async (): Promise<string[]> => {
      await click($('#desk-panel .agent-row[data-pane-id="p1"]'));
      const got = [
        ...document.querySelectorAll<HTMLElement>('#desk-panel [data-agent-more="p1"] [role="menuitem"]'),
      ].map((e) => e.dataset.action!);
      await click($('#desk-panel .agent-row[data-pane-id="p1"]')); // and closed again
      return got;
    };
    const under = await actions();
    assert.ok(
      under.includes('show') && !under.includes('ask'),
      "a row's menu in the column opens, without Ask: the Desk's composer is under the drawer",
    );
    await go('#/desk/personal');
    assert.ok((await actions()).includes('ask'), 'the drawer closed: Ask again');
    await setWide(false);
    assert.equal(bar(), '011100100', 'a phone again');
    assert.ok(!$('#topics-pane'), 'no right pane');
    // a stopped Desk, the only one: on a PC its bar has nothing to show, so none; its column in the sidebar
    const one = fresh();
    one.orchestrators = [one.orchestrators[1]];
    await showDesk('work', one);
    assert.ok(
      $('#screen-desk-stopped') && $('#topbar-right [data-action="needs"]'),
      'a phone: what waits there (p6) in its topbar',
    );
    await setWide(true);
    assert.deepEqual(
      [$('#topbar-title')!.textContent, $('#topbar-right')!.textContent, !!$('#topbar-right #btn-desk-menu')],
      ['stopped', '', false],
      'its state; a stopped Desk has no ⋮ (nothing to do to its conversation)',
    );
    assert.ok(
      $('#screen-desk-stopped') &&
        !$('#desk-status') &&
        $('#sidebar > #desk-panel #desk-panel-name')?.textContent === 'work',
      'no bar, its column in the sidebar',
    );
    await setWide(false);
  });

  it("a pane's ⋮ has Open in herdr on a PC only: it focuses the pane in herdr and says so", async () => {
    await overBase('p3');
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
  });

  it("a phone's drawer of Desks is on an entry of its own: Escape (a row's menu's first), Back and ✕ close it; a Desk picked on its rail shows under it, which stays open, and ✕ then closes it there", async () => {
    // a browser's replace(): in place, the new entry with no state yet, and its popstate at once (the hashchange comes later)
    vi.spyOn(location, 'replace').mockImplementation((url: string | URL) => {
      history.replaceState(null, '', String(url));
      dispatchEvent(new PopStateEvent('popstate', { state: null }));
    });
    await showDesk('personal');
    const len = history.length;
    const drawer = (): HTMLElement | null => $('[data-desk-drawer]');
    $('#btn-desks')!.focus(); // as a tap's press does
    await click($('#btn-desks'));
    assert.ok(
      drawer() &&
        typeof history.state?.deskDrawer === 'number' &&
        history.length === len + 1 &&
        location.hash === '#/desk/personal',
      'open, on an entry of its own at the same URL',
    );
    await esc(document.body);
    assert.ok(
      !drawer() && location.hash === '#/desk/personal' && history.state?.deskDrawer === undefined,
      'Escape: closed, its entry taken back off',
    );
    assert.ok(document.activeElement === $('#btn-desks'), 'the focus back on what opened it');
    await click($('#btn-desks'));
    await click($('[data-desk-drawer] .agent-row[data-pane-id="p1"]')); // its menu
    await esc($('[data-agent-more="p1"] [role="menuitem"]')!);
    assert.ok(drawer() && !$('[data-agent-more="p1"]'), "an Escape in a row's menu: the menu's");
    await esc(document.body);
    assert.ok(!drawer(), 'the next one the drawer’s');
    await click($('#btn-desks'));
    history.back(); // the phone's Back
    await settle();
    assert.ok(!drawer() && location.hash === '#/desk/personal', 'Back');
    // a Desk picked on its rail: shown under it, the drawer open on its column, on the same entry
    await click($('#btn-desks'));
    const open = history.length;
    await click($('[data-desk-drawer] #desk-rail a[data-desk="work"]'));
    assert.ok(
      drawer() && hash() === '#/desk/work' && typeof history.state?.deskDrawer === 'number' && history.length === open,
      "still open, on its entry, now the Desk's",
    );
    assert.ok(
      $('#screen #screen-desk-stopped') && $('[data-desk-drawer] #desk-panel-name')?.textContent === 'work',
      "work's screen under it, its column in it",
    );
    // an agent opened from it and closed again: the drawer back on its entry, still known as moved
    await click($('[data-desk-drawer] .agent-row[data-pane-id="p1"]'));
    await click($('[data-agent-more="p1"] [data-action="show"]'));
    assert.ok(hash() === '#/pane/p1' && !drawer(), "the agent's drawer in its place");
    await click($('#btn-drawer-close'));
    assert.ok(drawer() && hash() === '#/desk/work', 'closed: the drawer of Desks again, over work');
    const back = vi.spyOn(history, 'back');
    await click($('#btn-desk-drawer-close'));
    assert.ok(
      !drawer() && hash() === '#/desk/work' && history.state?.deskDrawer === undefined && back.mock.calls.length === 0,
      "✕: closed there, its entry the Desk's own (no Back, which would leave it)",
    );
    history.back();
    await settle();
    assert.equal(location.hash, '#/desk/personal', 'Back then: the Desk before, as after a link');
  });

  it("a Desk's Stop (its ⋮) stops its orchestrator after the confirm and says so, the Desk staying", async () => {
    await showDesk('personal');
    await deskAction('stop');
    await answer('POST /api/orchestrators/personal/stop', { ok: true });
    assert.deepEqual([toastTitles(), location.hash], [['Stopped'], '#/desk/personal']);
  });

  it('Settings opens in front of a Desk, which runs on under it; ✕ closes it back to the Desk as it is', async () => {
    await go(BASE); // a fresh entry for the Desk: none ahead of it
    await showDesk('personal');
    const desk = $('#screen #screen-pane.screen-desk');
    const before = history.length;
    await gear();
    assert.deepEqual(where(), ['#/settings', 'hl:personal', 'desk'], 'running on');
    assert.ok($('#modal-root .settings-sheet #screen-settings'), 'Settings, in its sheet');
    assert.ok($('#screen #screen-pane.screen-desk') === desk, 'the Desk under it, the same');
    assert.ok($('#screen')!.hasAttribute('inert') && $('#topbar')!.hasAttribute('inert'));
    const deskReads = transcripts('hl:personal');
    await click($('#btn-settings-close'));
    assert.equal(location.hash, '#/desk/personal');
    assert.ok(!$('#screen-settings'));
    assert.ok($('#screen #screen-pane.screen-desk') === desk, 'not drawn afresh');
    assert.equal(transcripts('hl:personal'), deskReads, 'no new view');
    assert.ok(!$('#screen')!.hasAttribute('inert'));
    assert.equal(
      history.length,
      before + 2,
      "the close went back, onto the entry of the drawer of Desks ⚙ was in (a phone's)",
    );
    assert.ok($('[data-desk-drawer] #btn-settings'), 'which shows again');
  });

  it('a Desk under Settings follows its orchestrator: stopped, or started again, it is drawn afresh under it', async () => {
    await showDesk('personal');
    await gear();
    const desk = $('#screen #screen-pane.screen-desk');
    const s = personalGone();
    await pushSettled(structuredClone(s));
    assert.equal(location.hash, '#/settings');
    assert.ok($('#screen #screen-desk-stopped') && $('#screen-settings'), 'stopped, under it');
    assert.ok(desk !== $('#screen #screen-pane.screen-desk'));
    s.orchestrators[0].paneId = 'hl:personal';
    await pushSettled(structuredClone(s));
    assert.ok($('#screen #screen-pane.screen-desk') && $('#screen-settings'), 'running again, under it');
    assert.equal(watches.at(-1), 'hl:personal:chat', 'the watch follows');
    s.orchestrators[0].paneId = null;
    await pushSettled(structuredClone(s));
    await click($('#btn-settings-close'));
    assert.deepEqual(where(), ['#/desk/personal', null, 'stopped']);
  });

  it("a Desk's done under Settings is seen as Settings closes, not before; a Desk's Clear failing meanwhile leaves Settings over it", async () => {
    store.seenDone = {};
    await clearUnderSettings();
    await answer('POST /api/orchestrators/personal/clear', { error: { code: 'boom', message: 'boom' } }, 500);
    assert.deepEqual(where(), ['#/settings', 'hl:personal', 'desk'], 'still over the Desk');
    const s = fresh();
    s.orchestrators[0].headless.status = 'done';
    s.orchestrators[0].headless.completionSeq = 11;
    await pushSettled(s);
    assert.equal(store.seenDone['hl:personal'], undefined, 'out of sight');
    await click($('#btn-settings-close'));
    assert.equal(location.hash, '#/desk/personal');
    assert.equal(store.seenDone['hl:personal'], 11, 'seen as Settings closes');
  });

  it("a Desk's Clear under Settings holds through the gap: closing Settings then shows no Start, and the replacement comes in", async () => {
    await clearUnderSettings();
    await answer('POST /api/orchestrators/personal/clear', { ok: true, paneId: 'hl:personal', name: 'personal' });
    await pushSettled(personalGone()); // the old child gone, the new one not up yet
    assert.ok(!$('#screen #screen-desk-stopped'), 'held, not stopped');
    await click($('#btn-settings-close'));
    assert.deepEqual(where(), ['#/desk/personal', 'hl:personal', 'desk'], 'still held: no Start');
    await pushSettled(); // the new child runs
    assert.deepEqual(where(), ['#/desk/personal', 'hl:personal', 'desk']);
  });

  it("a Desk's Clear under Settings whose replacement never shows: the toast after 8s, and the stopped Desk under it", async () => {
    await clearUnderSettings();
    await answer('POST /api/orchestrators/personal/clear', { ok: true, paneId: 'hl:personal', name: 'personal' });
    await pushState(personalGone());
    await act(async () => {
      vi.advanceTimersByTime(8_000);
    });
    await settle();
    assert.ok(toastTitles().includes('Orchestrator stopped'));
    assert.deepEqual(where(), ['#/settings', null, 'stopped'], 'Settings stays, the stopped Desk under it');
    await click($('#btn-settings-close'));
    assert.ok($('#screen #screen-desk-stopped'));
  });

  it('Settings taking the place of a drawer over a Desk whose orchestrator stopped meanwhile draws the Desk afresh', async () => {
    await pushState();
    await go(BASE);
    await go('#/desk/personal');
    await go('#/pane/p1');
    await pushState(personalGone()); // stopped while the drawer was open
    await swNavigate('#/settings');
    assert.deepEqual(where(), ['#/settings', null, 'stopped'], 'stopped under Settings, drawn afresh');
  });

  it("Settings from a pane's drawer (a notification) takes the drawer's place; a pane from Settings takes its", async () => {
    browserReplace();
    await showDesk('personal');
    const desk = $('#screen #screen-pane.screen-desk');
    const log = $('#screen #chat-log');
    await go('#/pane/p1');
    const len = history.length;
    const deskLooks = transcripts('hl:personal');
    await swNavigate('#/settings');
    assert.deepEqual(where(), ['#/settings', 'hl:personal', 'desk'], 'the Desk running again under it');
    assert.equal(history.length, len, "in the drawer's entry");
    assert.ok(!$('.agent-drawer #screen-pane') && $('#screen-settings'), 'over the Desk the drawer was over');
    assert.ok(
      $('#screen #screen-pane.screen-desk') === desk && $('#screen #chat-log') === log,
      'its view waiting under the drawer goes on: nothing drawn afresh',
    );
    assert.equal(transcripts('hl:personal'), deskLooks, 'nothing read again');
    assert.equal(watches.at(-1), 'hl:personal:chat');
    await swNavigate('#/pane/p3');
    assert.equal(location.hash, '#/pane/p3');
    assert.ok(!$('#screen-settings') && $('.agent-drawer #screen-pane'));
    await click($('#btn-drawer-close'));
    assert.equal(location.hash, '#/desk/personal', 'back to the Desk, past neither');
  });

  it("routes the SW's navigate message; an orchestrator's pane lands on its Desk, drawn afresh", async () => {
    await swNavigate('#/pane/p2');
    assert.equal(location.hash, '#/pane/p2');
    await go('#/desk/personal');
    const before = transcripts('hl:personal');
    await swNavigate('#/pane/hl%3Apersonal');
    assert.deepEqual(where(), ['#/desk/personal', 'hl:personal', 'desk']);
    assert.ok(transcripts('hl:personal') > before, "a new view reads the orchestrator's transcript");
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
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await settle();
    assert.equal(watches.at(-1), 'p3:chat:hidden', 'a transcript watch never pauses: nothing to resume');
    assert.deepEqual(closed, ['p3']);
    assert.equal(store.seenDone.p3, 4);
  });

  it('back in use without having been hidden (a PC’s other monitor or workspace), it closes the open pane’s OS notifications', async () => {
    const focus = () => act(async () => void window.dispatchEvent(new Event('focus')));
    await go('#/pane/p3');
    closed.length = 0;
    await focus();
    await settle();
    assert.deepEqual(closed, ['p3']);
    hidden = true;
    onTestFinished(() => {
      hidden = false;
    });
    await focus();
    await settle();
    assert.deepEqual(closed, ['p3'], 'not while hidden');
  });

  it('on a PC, in view again without the focus (another monitor) closes nothing: the user isn’t back', async () => {
    const real = window.matchMedia;
    onTestFinished(() => void vi.stubGlobal('matchMedia', real));
    fakeMedia(DESKTOP_QUERY, true);
    const hasFocus = vi.spyOn(document, 'hasFocus').mockReturnValue(false);
    onTestFinished(() => hasFocus.mockRestore());
    await go('#/pane/p3');
    closed.length = 0;
    await act(async () => void document.dispatchEvent(new Event('visibilitychange')));
    await settle();
    assert.deepEqual(closed, []);
    hasFocus.mockReturnValue(true);
    await act(async () => void window.dispatchEvent(new Event('focus')));
    await settle();
    assert.deepEqual(closed, ['p3']);
  });

  it("follows herdr's link with the dot and the banner", async () => {
    store.wsConnected = true;
    await act(async () => setAppState({ ...fresh(), connected: false }));
    const dot = $('#conn-dot')!;
    assert.deepEqual(
      [dot.className, dot.title, dot.getAttribute('aria-label')],
      ['conn-dot', 'Reconnecting…', 'Reconnecting…'],
      'shown (style.css hides .connected): named as the connection',
    );
    assert.equal($('#reconnect-banner')!.classList.contains('visible'), true);
    await act(async () => setAppState(fresh()));
    assert.equal($('#conn-dot')!.className, 'conn-dot connected');
    assert.equal($('#reconnect-banner')!.classList.contains('visible'), false);
  });

  it('shows an empty chat for a Desk whose State has none of its lists yet, until its transcript has a line', async () => {
    const s = fresh();
    // its lists (schedules, activity, the headless deferred, compactions, outbox…) left out on purpose: the web reads them `?? []`
    s.orchestrators.push({
      name: 'pilot',
      label: 'Pilot',
      paneId: 'hl:pilot',
      agents: [],
      todos: [],
      headless: {
        status: 'idle',
        completionSeq: 0,
        pending: null,
        usage: null,
        warnings: [],
        model: '',
        activeModel: '',
        models: [],
        compact: null,
      },
    } as unknown as OrchestratorView);
    await showDesk('pilot', s);
    await answer('GET /api/panes/hl%3Apilot/transcript', { available: false });
    assert.equal($('#chat-log')!.textContent, 'No messages yet.');
  });

  it('watches a pane opened from a chat pane on its terminal from the start', async () => {
    await go('#/pane/p1');
    await answer('/api/panes/p1/transcript', transcript[0]); // claude's transcript: chat

    await go('#/pane/p2'); // a shell: terminal only
    await answer('/api/panes/p2/read?source=visible', read[1]);
    await answer('/api/panes/p2/transcript', { available: false });
    assert.deepEqual(
      watches.slice(watches.lastIndexOf('p1:chat') + 1).filter((w) => w.startsWith('p2:')),
      ['p2:terminal'],
    );
  });

  it("has a phone's row of Desks right under the screen: a tap opens that Desk, in the same row; out of reach under Settings, none on a PC", async () => {
    await showDesk('personal');
    const row = $('#screen + #desk-tabs');
    const on = (): string | undefined => $('#desk-tabs [aria-current="page"]')?.dataset.tab;
    assert.deepEqual([on(), row?.inert], ['personal', false]);
    await click($('#desk-tabs [data-tab="work"]'));
    assert.deepEqual([...where(), on()], ['#/desk/work', null, 'stopped', 'work']);
    assert.ok($('#desk-tabs') === row, 'the same element');
    await gear();
    assert.ok(row!.inert);
    await click($('#btn-settings-close'));
    await setWide(true);
    assert.ok(!$('#desk-tabs'));
    await setWide(false);
  });

  it("draws the PC sidebar on a wide screen only, before the shell's elements, which stay as it comes and goes", async () => {
    await go(BASE);
    const shell = (): Array<HTMLElement | null> => ['#topbar', '#reconnect-banner', '#screen'].map($);
    const before = shell();
    const desk = $('#screen-desk-stopped');
    assert.ok(desk && !$('#sidebar'), 'no sidebar');
    await setWide(true);
    assert.ok($('#app > #sidebar')!.nextElementSibling === before[0], 'first in #app, before #topbar');
    await setWide(false);
    await setWide(true); // and the 401 below goes to the token screen with it wide
    assert.ok(
      shell().every((el, i) => el === before[i]),
      '#topbar, #reconnect-banner and #screen are the same elements',
    );
    assert.ok($('#screen-desk-stopped') === desk, 'the screen on show stays');
  });

  it("on a PC a running Desk's topics pane counts its chat's items and those in no topic", async () => {
    await showDesk('personal');
    await answer('/api/panes/hl%3Apersonal/transcript', {
      ...transcript[0],
      items: [{ kind: 'user', text: '[yoicks] w-review: working → done', sidechain: false, ts: null }],
    });
    assert.match($('#topics-pane')!.textContent!, /Everything1 item# w-review.*0 items are in no topic\.$/);
  });

  // the page's AudioContext, made at the first sound test's tap, plays on through the next one
  let audio: ReturnType<typeof fakeAudio>;
  it("plays the to-do sound for an item a Desk adds, never for the list a load's or a reconnect's first State brings", async () => {
    audio = fakeAudio();
    dispatchEvent(new Event('pointerup')); // a tap: the browser lets audio start
    const todos = (...ids: string[]): AppState => {
      const s = fresh();
      s.orchestrators[0].todos = ids.map((id) => ({ ...item(id, id), createdAt: 1 }));
      return s;
    };
    const socket = (): void => {
      store.wsOpens++;
      store.wsConnected = true;
    };
    socket();
    await pushState(todos('t1')); // the socket's first: the list as it is
    assert.deepEqual(audio.tones, []);
    await pushState(todos('t1', 't2'));
    const one = audio.tones.length;
    assert.ok(one > 0, 'a new item: the sound');
    await pushState(todos('t2'));
    await pushState(todos('t2'));
    assert.equal(audio.tones.length, one, 'none for an item gone or a State with nothing new');
    store.wsConnected = false; // down: polled States
    await pushState(todos('t2', 't3'));
    await pushState(todos('t2', 't3', 't4'));
    assert.equal(audio.tones.length, one, 'none from a poll');
    socket(); // back: its first State has what was added meanwhile
    await pushState(todos('t2', 't3', 't4', 't5'));
    assert.equal(audio.tones.length, one, "none for a reconnect's list");
    await pushState(todos('t2', 't3', 't4', 't5', 't6'));
    assert.equal(audio.tones.length, 2 * one);
  });

  it("plays a Desk's question as it opens and (a phone) its turn's reply once, each its own sound; never for a load's or a reconnect's first State", async () => {
    const real = window.matchMedia;
    onTestFinished(() => void vi.stubGlobal('matchMedia', real));
    fakeMedia(DESKTOP_QUERY, false);
    const desk = (seq: number, pending: string | null, deferred: string[] = []): AppState => {
      const s = fresh();
      const ask = (id: string) => ({
        id,
        questions: [{ question: `${id}?`, header: id, multiSelect: false, options: [{ label: 'a', description: '' }] }],
      });
      Object.assign(s.orchestrators[0].headless, {
        completionSeq: seq,
        pending: pending && ask(pending),
        deferred: deferred.map(ask),
      });
      return s;
    };
    const heard = async (s: AppState): Promise<string> => {
      audio.tones.length = 0;
      await pushState(s);
      return audio.tones.join(' ');
    };
    store.wsOpens++;
    store.wsConnected = true;
    assert.equal(await heard(desk(1, 'q1')), '', "the socket's first: as it is");
    const reply = await heard(desk(2, 'q1'));
    assert.ok(reply, 'a turn ended: its reply');
    assert.equal(await heard(desk(2, 'q1')), '', 'nothing new');
    assert.equal(await heard(desk(2, null, ['q1'])), '', 'the question put off');
    const question = await heard(desk(2, 'q2', ['q1']));
    assert.ok(question && question !== reply, 'a new question: a sound of its own');
    assert.equal(await heard(desk(2, 'q1', ['q1'])), '', 'one put off, open again');
    store.wsOpens++; // a reconnect
    assert.equal(await heard(desk(5, 'q3')), '', "its first State: what came meanwhile isn't news");
    assert.equal(await heard(desk(6, 'q3')), reply);
  });

  it("takes the open Desk's color (Settings): the root's data-desk-color, the browser's bar its frame's tone; none, as it was", async () => {
    // the frame's tone: style.css's dark.9, --desk at its share over black
    const share =
      +/--mantine-color-dark-9: color-mix\(in srgb, var\(--desk\) (\d+)%, #000\)/.exec(
        readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../../style.css'), 'utf8'),
      )![1] / 100;
    const frame =
      '#' +
      [0x10, 0x98, 0xad]
        .map((v) =>
          Math.round(v * share)
            .toString(16)
            .padStart(2, '0'),
        )
        .join('');
    assert.equal(frame, '#042b30');
    const style = Object.assign(document.createElement('style'), {
      textContent: '[data-desk-color=cyan] { --desk: #1098ad; }',
    });
    const bar = Object.assign(document.createElement('meta'), { name: 'theme-color', content: '#111318' });
    document.head.append(style, bar);
    onTestFinished(() => {
      style.remove();
      bar.remove();
    });
    const s = fresh();
    s.orchestrators[0].color = 'cyan';
    await showDesk('personal', s);
    assert.deepEqual([document.documentElement.dataset.deskColor, bar.content], ['cyan', frame]);
    await go(BASE); // work: none
    assert.deepEqual([document.documentElement.dataset.deskColor, bar.content], [undefined, '#111318']);
    await go('#/desk/personal');
    s.orchestrators[0].color = '';
    await pushSettled(s); // taken out on another device
    assert.deepEqual([document.documentElement.dataset.deskColor, bar.content], [undefined, '#111318']);
  });

  it('a 401 shows the token screen with its message, the token gone (and no PC sidebar)', async () => {
    await go(BASE);
    assert.ok($('#sidebar'), 'wide, from the test before');
    void apiGet('/api/state').catch(() => {}); // any request
    await answer('GET /api/state', {}, 401);
    assert.equal(
      $('#screen #screen-login .login-subtitle')!.textContent,
      'Session expired or token invalid. Please enter your token.',
    );
    assert.equal(localStorage.getItem('herdr_token'), null);
    assert.ok(!$('#sidebar'), 'no sidebar over the token screen');
  });
});
