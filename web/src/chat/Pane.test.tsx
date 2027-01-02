// @vitest-environment happy-dom

import assert from 'node:assert/strict';
import { act, useState } from 'react';
import { afterEach, beforeEach, describe, it, vi } from 'vitest';
import { holdBridge, type Req } from '../../test/bridge.ts';
import { read, state as recorded, transcript } from '../../test/contract.gen.ts';
import { fakeMedia, fire, render } from '../../test/render.ts';
import { item } from '../../test/rows.ts';
import { AgentDrawer } from '../app/AgentDrawer.tsx';
import { orchestratorOfPane } from '../app/routes.ts';
import type { Sheet } from '../app/shell.ts';
import { closeDeskDrawer, DeskDrawer } from '../desk/DeskDrawer.tsx';
import { DeskPanel } from '../desk/DeskPanel.tsx';
import { draftKey, setDraft, setQuote } from '../shared/drafts.ts';
import { clearToasts, getToasts } from '../shared/notify.ts';
import { setAppState, store } from '../shared/store.ts';
import { WIDE_QUERY } from '../theme.ts';
import { quoteLine } from '../transcript/quotes.ts';
import type { AppState, WsMessage } from '../types.ts';
import { deskTopbar } from './DeskBar.tsx';
import { Pane } from './Pane.tsx';
import { paneViewOnState } from './pane-state.ts';

// The socket: pane-view.ts subscribes itself; the test delivers messages to whoever listens.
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

// The bridge: every request waits until the test answers it.
let reqs: Req[];
const flush = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};
async function answer(match: string, body: unknown, status = 200, nth = 0): Promise<void> {
  const r = reqs.filter((q) => !q.answered && `${q.method} ${q.url}`.includes(match))[nth]; // nth: the nth still open
  assert.ok(
    r,
    `no open request ${match} (open: ${reqs
      .filter((q) => !q.answered)
      .map((q) => `${q.method} ${q.url}`)
      .join(', ')})`,
  );
  r.answered = true;
  await act(async () => {
    r.answer(status, body);
    await flush();
  });
}
const posts = (paneId: string) =>
  reqs.filter((q) => q.method === 'POST' && q.url === `/api/panes/${paneId}/input`).map((q) => q.body);
const deskPosts = () =>
  reqs.filter((q) => q.method === 'POST' && q.url === '/api/orchestrators/personal/send').map((q) => q.body);
const BOOM = { error: { code: 'x', message: 'boom' } };
const P2_INPUT = 'POST /api/panes/p2/input';

const fresh = (): AppState => structuredClone(recorded); // p1 claude working, p2 a shell, p7 codex; the orchestrator "personal" runs (hl:personal)
let desktop: boolean;
let unmount: () => Promise<void>;
let container: HTMLElement;

const noActions = () => ({ rename: () => {}, clear: () => {}, stop: () => {}, openInHerdr: () => {} });
/** A pane as mounted, in its drawer over `back`; a Desk with its topbar's slots, then the screen, and (a phone's) its drawer of Desks. */
async function show(
  paneId: string,
  desk = false,
  back = '#/desk/work',
  name = desk ? orchestratorOfPane(store.appState, paneId)?.name : undefined,
): Promise<void> {
  store.view.activePaneId = paneId;
  store.view.deskMode = desk;
  store.view.paneBackRoute = back;
  store.view.paneOverBase = false;
  const t = deskTopbar(paneId, name ?? '');
  ({ container, unmount } = await render(
    desk ? (
      <>
        <div id="tb">
          {t.left}
          {t.title}
          {t.right}
        </div>
        <Pane paneId={paneId} desk name={name} />
        <DeskDrawer desk={name ?? null} dot={null} />
      </>
    ) : (
      <AgentDrawer sheet={{ paneId, key: 1, open: true, opener: null, openedPane: paneId }} actions={noActions} />
    ),
  ));
}
const showDesk = async (): Promise<void> => {
  location.hash = '#/desk/personal';
  await show('hl:personal', true);
};
const reopen = async (paneId: string, desk = false): Promise<void> => {
  await unmount();
  await show(paneId, desk);
};
/** p1, claude and working, on its chat with its transcript. */
async function onChat(): Promise<void> {
  await show('p1');
  await answer('/transcript', transcript[0]);
}
const $ = <T extends HTMLElement = HTMLElement>(sel: string): T => container.querySelector<T>(sel)!;
const ta = () => $<HTMLTextAreaElement>('#pane-input');
// a pane's view toggle (Chat | Term): the mode on show, and a tap on a segment
const shownMode = (): string => $<HTMLInputElement>('#btn-view-toggle input:checked').value;
const pick = (mode: 'chat' | 'terminal'): Promise<void> =>
  fire(() => $(`#btn-view-toggle [data-mode="${mode}"]`).click());
const type = (text: string) =>
  fire(() => {
    ta().value = text;
    ta().dispatchEvent(new Event('input', { bubbles: true }));
  });
/** A keydown on the composer; true when it was not prevented (a newline goes in). */
async function key(init: KeyboardEventInit & { keyCode?: number }): Promise<boolean> {
  let ok = true;
  await fire(() => {
    ok = ta().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...init }));
  });
  return ok;
}
const send = async (text: string): Promise<void> => {
  await type(text);
  await key({});
};
const drafts = (): Record<string, string> => JSON.parse(localStorage.getItem('herdr_drafts') ?? '{}');

beforeEach(() => {
  reqs = holdBridge();
  unmount = async () => {};
  desktop = true;
  vi.stubGlobal('matchMedia', (q: string) => ({ matches: q === '(hover: hover) and (pointer: fine)' && desktop }));
  localStorage.clear();
  clearToasts();
  store.seenDone = {};
  location.hash = '#/desk/work';
  setAppState(fresh());
});
afterEach(async () => {
  // a send left in flight would keep its text in Composer.tsx's sendingDrafts, which outlives the test
  await act(async () => {
    for (const q of reqs)
      if (!q.answered && q.method === 'POST') {
        q.answered = true;
        q.answer(200, { ok: true });
      }
    await flush();
  });
  await unmount();
  vi.unstubAllGlobals();
});

describe('composer', () => {
  describe("a shell's (p2)", () => {
    beforeEach(() => show('p2'));

    it('on a PC Enter sends the text with enter, not a newline', async () => {
      await type('ls');
      assert.equal(await key({}), false, 'the Enter is prevented');
      assert.deepEqual(posts('p2'), [{ text: 'ls', enter: true }]);
    });

    it('a sent message leaves the field empty', async () => {
      await send('ls');
      await answer(P2_INPUT, { ok: true });
      assert.equal(ta().value, '');
    });

    it.each<[string, KeyboardEventInit & { keyCode?: number }, boolean]>([
      ['Shift+Enter', { shiftKey: true }, true],
      ['an IME Enter (isComposing)', { isComposing: true }, true],
      ['an IME Enter (keyCode 229)', { keyCode: 229 }, true],
      ['Enter on a touch device', {}, false],
    ])('%s inserts a newline', async (_, init, pc) => {
      await type('ls');
      desktop = pc;
      assert.equal(await key(init), true);
      assert.deepEqual(posts('p2'), []);
    });

    describe("a terminal's editing keys", () => {
      const ctrlW = { key: 'w', ctrlKey: true };
      afterEach(() => {
        delete (document as { execCommand?: unknown }).execCommand;
      });

      it('with Settings’ switch on, on a PC: Ctrl+W deletes the word before the caret, its draft too, and the browser’s own is prevented', async () => {
        localStorage.setItem('herdr_terminal_keys', 'true');
        await type('今日は良い天気です');
        assert.equal(await key(ctrlW), false);
        assert.deepEqual([ta().value, drafts()['pane:p2']], ['今日は良い天気', '今日は良い天気']);
        assert.deepEqual(posts('p2'), []);
      });

      it('deletes through the browser’s own delete, so Undo takes it back', async () => {
        localStorage.setItem('herdr_terminal_keys', 'true');
        const done: [string, string][] = [];
        (document as { execCommand?: unknown }).execCommand = (cmd: string): boolean => {
          const t = ta();
          done.push([cmd, t.value.slice(t.selectionStart, t.selectionEnd)]);
          return true;
        };
        await type('git status');
        assert.equal(await key({ key: 'u', ctrlKey: true }), false);
        assert.deepEqual(done, [['delete', 'git status']]);
      });

      it.each<[string, string | null, boolean]>([
        ['off by default', null, true],
        ['on, on a touch device', 'true', false],
      ])('%s: Ctrl+W is the browser’s', async (_, stored, pc) => {
        if (stored) localStorage.setItem('herdr_terminal_keys', stored);
        desktop = pc;
        await type('foo bar');
        assert.equal(await key(ctrlW), true);
        assert.equal(ta().value, 'foo bar');
      });
    });

    it('a held Enter (auto-repeat) sends once', async () => {
      await send('ls');
      assert.equal(await key({ repeat: true }), false);
      assert.equal(posts('p2').length, 1);
    });

    it('a second Enter or Send while the send is on its way sends nothing more', async () => {
      await send('ls');
      assert.equal(await key({}), false, 'no newline either');
      await fire(() => $('#btn-send-enter').click());
      assert.equal(posts('p2').length, 1);
      await answer(P2_INPUT, { ok: true });
      assert.equal(ta().value, '');
    });

    it('a message sent, another, then the first again while both are on their way: the first goes once', async () => {
      await send('one');
      await send('two');
      await send('one');
      assert.deepEqual(
        posts('p2').map((b) => b.text),
        ['one', 'two'],
      );
    });

    it('a failed send can be sent again', async () => {
      await send('ls');
      await answer(P2_INPUT, BOOM, 500);
      await key({});
      assert.equal(posts('p2').length, 2);
    });

    it('sends nothing empty', async () => {
      await fire(() => $('#btn-send-enter').click());
      assert.equal(posts('p2').length, 0);
    });

    it('keeps what is typed while a send is in flight', async () => {
      await send('ls');
      await type('ls -l');
      await answer(P2_INPUT, { ok: true });
      assert.equal(ta().value, 'ls -l');
    });

    it('a failed send keeps its text and says why', async () => {
      await send('bad');
      await answer(P2_INPUT, BOOM, 500);
      assert.equal(ta().value, 'bad');
      assert.deepEqual(
        getToasts().map((t) => `${t.title}: ${t.body}`),
        ['Send failed: boom'],
      );
    });

    it('keeps an unsent draft per pane and per Desk, stored, across leaving and reopening', async () => {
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
      await send('p2 draft');
      await answer(P2_INPUT, BOOM, 500);
      await reopen('p2');
      assert.equal(ta().value, 'p2 draft');
    });

    it('a composer reopened while its draft is sent shows none of it, which stays stored until sent', async () => {
      await send('p2 draft');
      await reopen('p2');
      assert.equal(ta().value, '', 'not shown, so not sent twice');
      assert.equal(drafts()['pane:p2'], 'p2 draft', 'stored: a reload mid-send keeps it');
    });

    it('a draft sent while its composer was reopened is forgotten once sent', async () => {
      await send('p2 draft');
      await reopen('p2');
      await answer(P2_INPUT, { ok: true });
      assert.equal(ta().value, '');
      await reopen('p2');
      assert.equal(ta().value, '');
    });

    it('a draft edited mid-send back to what went out is forgotten once sent', async () => {
      await send('a');
      await type('ab');
      await type('a');
      await answer(P2_INPUT, { ok: true });
      await reopen('p2');
      assert.equal(ta().value, '');
    });

    it('of two failed sends the last one stays the draft', async () => {
      await send('one');
      await send('two');
      await answer(P2_INPUT, BOOM, 500);
      await answer(P2_INPUT, BOOM, 500);
      await reopen('p2');
      assert.equal(ta().value, 'two');
    });

    describe('"two" sent, then "three" while it is on its way, and two\'s send failed', () => {
      beforeEach(async () => {
        await send('two');
        await send('three');
        await answer(P2_INPUT, BOOM, 500);
      });

      it('leaves the newer draft as it is', () => assert.equal(ta().value, 'three'));

      it("the newer send's success empties the field", async () => {
        await answer(P2_INPUT, { ok: true });
        assert.equal(ta().value, '');
      });
    });

    it('a send failing after a newer one went brings its text back as the draft', async () => {
      await send('four');
      await send('five');
      await answer(P2_INPUT, { ok: true }, 200, 1); // five went
      await answer(P2_INPUT, BOOM, 500); // four didn't
      assert.equal(ta().value, 'four');
      await reopen('p2');
      assert.equal(ta().value, 'four');
    });
  });

  it.each([
    ['p1', 'claude', { clear: true }],
    ['p7', 'codex', {}],
  ])('a send on %s (%s) asks for clear only on a claude pane', async (paneId, _, extra) => {
    await show(paneId);
    await type('/clear'); // a pane's goes as typed: only a Desk's opens a dialog
    await fire(() => $('#btn-send-enter').click());
    assert.deepEqual(posts(paneId), [{ text: '/clear', enter: true, ...extra }]);
  });

  it("a pane's composer has no + for images (a headless Desk's only)", async () => {
    await show('p1');
    assert.ok(container.querySelector('#btn-attach') === null);
  });

  it("a Desk's reply goes once, an IME's confirming Enter and two more before the bridge answers", async () => {
    setQuote(draftKey('', 'personal'), quoteLine('you', 'done'));
    await showDesk();
    await type('何をすればいい？');
    await key({ isComposing: true });
    await key({});
    await key({});
    await fire(() => $('#btn-send-enter').click());
    assert.deepEqual(deskPosts(), [{ text: '> Replying to your message: done\n\n何をすればいい？' }]);
  });

  it("a Desk's message on its way goes once, though an earlier one's success took its quote away", async () => {
    setQuote(draftKey('', 'personal'), quoteLine('you', 'done'));
    await showDesk();
    await send('one');
    await send('two');
    await answer('POST /api/orchestrators/personal/send', { ok: true }); // one went, and its quote with it
    await key({});
    assert.deepEqual(
      deskPosts().map((b) => b.text),
      ['> Replying to your message: done\n\none', '> Replying to your message: done\n\ntwo'],
    );
  });

  it("a Desk's Add to to-do line ■ gave back, sent alone, goes once however often Enter is pressed", async () => {
    setQuote(draftKey('', 'personal'), '> Add to to-do: buy milk');
    await showDesk();
    await key({});
    await key({});
    assert.equal(deskPosts().length, 1);
  });

  it("a Desk's Add to to-do line ■ gave back goes once, a second Enter landing as the first went, before React draws", async () => {
    setQuote(draftKey('', 'personal'), '> Add to to-do: buy milk');
    await showDesk();
    await key({});
    const first = reqs.find((q) => q.url === '/api/orchestrators/personal/send')!;
    first.answered = true;
    await act(async () => {
      first.answer(200, { ok: true });
      await flush();
      ta().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      await flush();
    });
    assert.equal(deskPosts().length, 1);
  });

  it("a Desk's failed send keeps its text in the Desk's composer", async () => {
    await showDesk();
    await send('desk draft');
    await answer('POST /api/orchestrators/personal/send', BOOM, 500);
    assert.equal(ta().value, 'desk draft');
  });

  const storedKeys = (): void => {
    for (const k of [
      draftKey('p2'),
      draftKey('p99'),
      draftKey('p4', 'personal'),
      draftKey('', 'gone'),
      'thread:personal:p2',
    ])
      setDraft(k, k);
    for (const k of [draftKey('p4', 'personal'), draftKey('', 'gone')]) setQuote(k, k);
  };

  it('keeps every draft and quote while herdr is out of reach', () => {
    storedKeys();
    setAppState({ ...fresh(), connected: false, workspaces: [], orchestrators: [] });
    assert.deepEqual(Object.keys(drafts()), [
      'pane:p2',
      'pane:p99',
      'home:personal',
      'home:gone',
      'thread:personal:p2',
    ]);
    assert.deepEqual(Object.keys(JSON.parse(localStorage.getItem('herdr_draft_quotes')!)), [
      'home:personal',
      'home:gone',
    ]);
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
});

describe('answer panel', () => {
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
  const options = () => [...container.querySelectorAll<HTMLButtonElement>('#chat-prompt .ask-opt')];

  it("shows the prompt's options between the pane body and the input bar while the pane is blocked in chat", async () => {
    await show('p6'); // a claude pane blocked on a question, on its chat
    await answer('/transcript', transcript[0]);
    await answer('/read?source=visible&format=ansi', { ansi: ASK });
    const panel = $('#chat-prompt');
    assert.ok(panel.previousElementSibling === $('#pane-view') && panel.nextElementSibling === $('.input-bar'));
    assert.deepEqual(
      options().map((b) => b.textContent),
      ['1apple', '2banana', '3cherry'],
    );
  });
});

describe('quick keys', () => {
  it('POSTs each of the 12 payloads exactly once', async () => {
    await show('p2');
    const keys = [...container.querySelectorAll<HTMLButtonElement>('.qkey')];
    assert.deepEqual(
      keys.map((b) => b.textContent),
      ['Enter', '⌫', 'Esc', 'Ctrl+C', '↑', '↓', 'Tab', 'y', 'n', '1', '2', '3'],
    );
    for (const b of keys) await fire(() => b.click());
    assert.deepEqual(posts('p2'), [
      { keys: ['enter'] },
      { keys: ['backspace'] },
      { keys: ['esc'] },
      { keys: ['ctrl+c'] },
      { keys: ['up'] },
      { keys: ['down'] },
      { keys: ['tab'] },
      { text: 'y', enter: true },
      { text: 'n', enter: true },
      { text: '1' },
      { text: '2' },
      { text: '3' },
    ]);
  });
});

describe('pane header', () => {
  const wide = () =>
    vi.stubGlobal('matchMedia', (q: string) => ({
      matches: q === WIDE_QUERY,
      addEventListener() {},
      removeEventListener() {},
    }));

  it.each([
    ['a phone', false, 'true'],
    ['a wide screen (the sidebar beside it usable)', true, 'false'],
  ])('on %s its sheet has aria-modal %s', async (_, isWide, modal) => {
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
      return (
        <>
          <aside id="sidebar">
            <button type="button" id="side">
              a
            </button>
          </aside>
          <main id="screen" key={k}>
            <button type="button" data-pane-id="p2">
              chip
            </button>
          </main>
          <AgentDrawer sheet={s} actions={noActions} />
        </>
      );
    }
    const host = async (opener: HTMLElement | null): Promise<void> => {
      ({ container, unmount } = await render(<Host opener={opener} />));
    };
    // closed on p7, opened on p2 (pane to pane in between): the chip is p2's
    const close = (opener: HTMLElement | null) =>
      fire(() => set({ paneId: 'p7', key: 3, open: false, opener, openedPane: 'p2' }));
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

    it('the pane it opened on gone too, to the control for the pane on show', async () => {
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

  it('a pick switches the view, kept in memory only', async () => {
    await onChat();
    await pick('terminal');
    assert.equal(shownMode(), 'terminal');
    assert.equal(localStorage.getItem('herdr_pane_view'), null, 'nothing stored');
    await pick('chat');
    assert.equal(shownMode(), 'chat');
  });
});

describe('read-only chat', () => {
  const bar = () => $('#pane-input').closest<HTMLElement>('.input-bar')!;

  it("a pane's chat hides its composer and keys", async () => {
    await show('p1'); // on its chat at once
    assert.equal(bar().style.display, 'none');
    await answer('/transcript', transcript[0]);
    assert.equal(bar().style.display, 'none');
  });

  // a message's menu (in #modal-root, the theme's portal): Copy and its Markdown as written (no Reply, no ↩: a pane's
  // chat is read-only)
  const actions = () =>
    [...document.querySelectorAll<HTMLElement>('#modal-root [data-action]')].map((e) => e.dataset.action);
  beforeEach(() => {
    document.body.insertAdjacentHTML('beforeend', '<div id="modal-root"></div>');
  });
  afterEach(() => {
    document.querySelector('#modal-root')?.remove();
  });

  it("a message's menu, from a right click on a PC, has Copy and Show raw text", async () => {
    await onChat();
    const msg = $('#chat-log .chat-assistant');
    assert.ok(msg.querySelector('.chat-reply') === null, 'no ↩');
    await fire(() => {
      msg.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 5, clientY: 5 }));
    });
    assert.deepEqual(actions(), ['copy', 'raw']);
    await fire(() => document.querySelector<HTMLElement>('#modal-root [data-action="raw"]')!.click());
    assert.equal(msg.querySelector('.chat-raw')!.textContent, 'Done: fixed it.');
  });

  it("a message's menu, from a tap on a phone, too", async () => {
    desktop = false;
    await onChat();
    const msg = $('#chat-log .chat-assistant');
    await fire(() => {
      msg.dispatchEvent(new TouchEvent('touchstart', { bubbles: true }));
      msg.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    assert.deepEqual(actions(), ['copy', 'raw']);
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
    Object.defineProperty(log(), 'scrollHeight', {
      configurable: true,
      get: () => 1800 + 100 * log().querySelectorAll('.chat-item').length,
    });
    Object.defineProperty(log(), 'clientHeight', { configurable: true, get: () => 500 });
  };
  const scroll = (top: number): Promise<void> =>
    fire(() => {
      log().scrollTop = top;
      log().dispatchEvent(new Event('scroll'));
    });
  const more = (): Promise<void> =>
    fire(() => {
      for (const fn of wsListeners)
        fn({
          type: 'transcript_items',
          paneId: 'p1',
          available: true,
          sessionId: transcript[0].sessionId!,
          items: [{ kind: 'assistant', text: 'more', sidechain: false, ts: null }],
          cursor: 300,
          reset: false,
        });
    });
  /** p1's chat (or the Desk's) on show, at its newest message, as a browser tells its jump there. */
  async function atEnd(desk = false): Promise<void> {
    if (desk) await showDesk();
    else await show('p1'); // p1 working: ■ Interrupt under its chat
    layout();
    await answer('/transcript', transcript[0]);
    await scroll(log().scrollTop);
  }
  const indicator = () => container.querySelector('.mantine-Indicator-indicator');
  beforeEach(() => {
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: q === '(prefers-reduced-motion: reduce)' }));
  });

  it("a pane's ↓ is hidden at the chat's newest message", async () => {
    await atEnd();
    assert.ok(!jump());
  });

  describe('while the chat is scrolled up', () => {
    beforeEach(async () => {
      await atEnd();
      await scroll(100);
    });

    it('shows, with no dot', () => {
      assert.equal(jump().getAttribute('aria-label'), 'Jump to the latest message');
      assert.ok(!indicator());
    });

    it('sits over the chat, above the bar under it', () =>
      assert.match(jump().parentElement!.className, /(^| )bottom-3( |$)/));

    it('new messages leave the chat where the user reads and put a dot on it', async () => {
      await more();
      assert.equal(log().scrollTop, 100);
      assert.equal(jump().getAttribute('aria-label'), 'Jump to the latest message (new messages)');
      assert.ok(indicator());
    });

    it('with nothing under the chat it sits above the home indicator', async () => {
      const s = fresh();
      s.workspaces[0].tabs[0].panes[0].agent!.status = 'idle';
      await fire(() => setAppState(s));
      assert.match(jump().parentElement!.className, /bottom-\[calc\(var\(--safe-bottom\)\+12px\)\]/);
    });

    it('a tap goes to the newest message at once (reduced motion) and hides it', async () => {
      await more();
      await fire(() => jump().click());
      assert.equal(log().scrollTop, log().scrollHeight);
      assert.ok(!jump());
    });
  });

  it("a Desk's works the same", async () => {
    await atEnd(true);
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
  const hashSettled = (): Promise<void> =>
    act(
      () =>
        new Promise<void>((r) => {
          setTimeout(r, 0);
        }),
    );
  // Mantine puts the focus back 10 ms on
  const later = (): Promise<void> =>
    fire(
      () =>
        new Promise<void>((res) => {
          setTimeout(res, 30);
        }),
    );
  const working = (): AppState => {
    const s = fresh();
    s.orchestrators[0].headless.status = 'working';
    return s;
  };
  const told = () => $('#pane-view ~ [role="status"]').textContent;
  const escape = (on: EventTarget, repeat = false) =>
    fire(() => on.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, repeat })));

  describe('ready, on a phone', () => {
    beforeEach(() => desk());

    it("has in its topbar the Desk's square, its name and its state", () => {
      assert.equal(
        $('#tb #btn-desks').textContent,
        'P',
        'its square: its first letter, no count (nothing waits at work)',
      );
      assert.equal($('#btn-desks').getAttribute('aria-label'), 'Desks');
      assert.equal($('#tb #desk-title').textContent, 'Personal');
      assert.equal($('#tb .desk-state').textContent, 'ready');
    });

    it("has in its topbar no Needs you with nothing waiting, nor ⚙ (its drawer's rail has it), switcher, counts, view toggle or ⋮ without actions", () => {
      assert.equal(container.querySelector('[data-action="needs"]'), null);
      assert.ok(
        !container.querySelector('#btn-settings') &&
          !container.querySelector('.desk-switch') &&
          !container.querySelector('.desk-counts'),
      );
      assert.ok(
        container.querySelector('#btn-view-toggle') === null && container.querySelector('#btn-desk-menu') === null,
      );
    });

    it('opens its drawer of Desks at its square, the rail then its column', async () => {
      assert.equal(container.querySelector('[data-desk-drawer]'), null, 'closed until tapped');
      await fire(() => $('#btn-desks').click());
      assert.ok(
        $('[data-desk-drawer] #desk-rail') && $('[data-desk-drawer] #desk-panel-name').textContent === 'Personal',
      );
      assert.equal($('#btn-desks').getAttribute('aria-expanded'), 'true');
    });

    it('names itself in its composer', () =>
      assert.equal($('#pane-input').getAttribute('placeholder'), 'Message Personal…'));
  });

  describe("p3's row's actions in the drawer of Desks", () => {
    beforeEach(async () => {
      await desk();
      await fire(() => $('#btn-desks').click());
      await fire(() => $('[data-desk-drawer] [role="tab"]:last-child').click()); // Agents
      await fire(() => $('[data-desk-drawer] [data-agent-menu="p3"] + div [data-action="agent-actions"]').click());
    });
    const choose = (action: string): Promise<void> =>
      fire(() => $(`[data-agent-sheet="p3"] [data-action="${action}"]`).click());
    const keep = () => $('[data-desk-drawer] [data-agent-stop="p3"] [data-action="stop-keep"]');

    it('its Ask closes the drawer and quotes the agent in the composer', async () => {
      await choose('ask');
      assert.equal(container.querySelector('[data-desk-drawer]'), null);
      assert.equal($('#composer-quote').dataset.quoteOf, 'agent');
      assert.equal($('#composer-quote').textContent, 'Asking about an agentw-review — レビューの指摘を直す');
    });

    it('its Ask leaves the focus in the composer, to type the question', async () => {
      await choose('ask');
      await later();
      assert.ok(document.activeElement === ta());
    });

    it("its Ask's quote is dropped by its ×", async () => {
      await choose('ask');
      await fire(() => $('#composer-quote [aria-label="Cancel the question about the agent"]').click());
      assert.equal(container.querySelector('#composer-quote'), null);
    });

    describe('its Stop agent…, then Escape on its confirm', () => {
      beforeEach(async () => {
        await choose('stop');
        await escape(keep());
      });

      it('is its Keep, the drawer staying open', () => {
        assert.ok(container.querySelector('[data-desk-drawer]'), 'the drawer stays open');
        assert.ok(
          !container.querySelector('[data-agent-stop="p3"]') &&
            container.querySelector('[data-desk-drawer] .agent-row[data-pane-id="p3"]'),
          'the row back',
        );
      });

      it("leaves the drawer open at that Escape's repeats, the key held", async () => {
        await escape(document.body, true);
        assert.ok(container.querySelector('[data-desk-drawer]'));
      });
    });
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
      await fire(() =>
        $$('[data-agent-more="p3"]').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })),
      );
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
  /** personal: one item due now and one later; work: one due now, and no agents, so its count is its item alone. */
  const withTodos = (): AppState => {
    const s = fresh();
    s.orchestrators[0].todos = [item('a1b2c3', 'merge PR #119'), item('d4e5f6', 'later on', Date.now() + 3_600_000)];
    s.orchestrators[1].agents = [];
    s.orchestrators[1].todos = [item('0a0b0c', 'log in')];
    return s;
  };
  /** personal with one item due later alone, work with none. */
  const onlyLater = (): AppState => {
    const s = withTodos();
    s.orchestrators[0].todos = [item('d4e5f6', 'later on', Date.now() + 3_600_000)];
    s.orchestrators[1].todos = [];
    return s;
  };

  it.each([
    ['what waits on the user at this Desk', blockedHereAndThere, 'Needs you · 1', '1'],
    ['the to-do items due now, with nothing blocked', withTodos, 'Needs you · 1', '0'],
    ['only items due later as a dim To-do', onlyLater, 'To-do · 1', '0'],
  ])('Needs you counts %s', async (_, s, text, blocked) => {
    await desk(s());
    assert.equal($('[data-action="needs"]').textContent, text);
    assert.equal($('[data-action="needs"]').dataset.blocked, blocked);
  });

  it.each([
    ['what waits on the user at the other Desks', blockedHereAndThere, '1'],
    ["the other Desks' to-do items due now", withTodos, '1'],
    ['nothing for Desks with no item due now', onlyLater, null],
  ])('its square counts %s', async (_, s, n) => {
    await desk(s());
    assert.equal(container.querySelector('#btn-desks .desk-needs')?.textContent ?? null, n);
    assert.equal($('#btn-desks').getAttribute('aria-label'), n ? `Desks, ${n} waiting on you at the others` : 'Desks');
  });

  describe('three State pushes: working, idle, working', () => {
    const WORKS = 'The orchestrator is working on a reply.';
    let node: HTMLTextAreaElement;
    let heard: string[];
    beforeEach(async () => {
      await desk();
      await type('half-typed');
      node = ta();
      heard = [];
      for (const status of ['working', 'idle', 'working'] as const) {
        const s = fresh();
        s.orchestrators[0].headless.status = status;
        await fire(() => setAppState(s));
        heard.push(told()!);
      }
    });

    it('keep the same textarea', () => assert.ok(ta() === node));

    it('keep what is typed in it', () => assert.equal(ta().value, 'half-typed'));

    it('are heard by a screen reader, once a push, not each tool', () => assert.deepEqual(heard, [WORKS, '', WORKS]));
  });

  it('once it stops working its ■ goes and its state reads ready', async () => {
    await desk(working());
    assert.equal($('.desk-state').textContent, 'working…');
    await fire(() => {
      setAppState(fresh());
      paneViewOnState();
    }); // app/routing.tsx's, on each State
    assert.ok(container.querySelector('#btn-desk-interrupt') === null);
    assert.equal(told(), '');
    assert.equal($('.desk-state').textContent, 'ready');
  });

  it("on a PC the topbar's state is in its status's color", async () => {
    fakeMedia(WIDE_QUERY, true);
    await desk(working());
    assert.match($('#tb .desk-state').style.color, /working/);
  });

  it('going to a phone width puts its name back before its state', async () => {
    const setWide = fakeMedia(WIDE_QUERY, true);
    await desk();
    await setWide(false);
    assert.ok($('#tb #desk-title').textContent === 'Personal' && $('#tb .desk-state').textContent === 'ready');
  });

  it('with one Desk its topbar still has its square, its name and its state', async () => {
    const s = fresh();
    s.orchestrators = [s.orchestrators[0]];
    await desk(s);
    assert.equal($('#tb').textContent, 'PPersonalready');
  });
});
