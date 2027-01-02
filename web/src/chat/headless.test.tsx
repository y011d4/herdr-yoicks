// @vitest-environment happy-dom
// A headless orchestrator (hl:<name>): the pane made for it where panes are looked up, its routes and
// watch, and its Desk: chat only, its sends, question, ■, usage and warnings through
// /api/orchestrators/:name/*; the alerts, the Claude Code check and the [yoicks] notice.

import assert from 'node:assert/strict';
import { act } from 'react';
import { afterEach, beforeEach, describe, it, onTestFinished, vi } from 'vitest';
import { fakeAudio } from '../../test/audio.ts';
import { holdBridge, type Req, sent } from '../../test/bridge.ts';
import { config, messages, permission, state as recorded, transcript } from '../../test/contract.gen.ts';
import { posted, respond } from '../../test/headless.ts';
import { fakeMedia, fire, render, settle } from '../../test/render.ts';
import { item } from '../../test/rows.ts';
import { Modals } from '../app/Modals.tsx';
import { openAgentNamed, settingsFieldAsked, settingsOpened } from '../app/nav.ts';
import { orchestratorOfPane, resolveRoute } from '../app/routes.ts';
import { closeDeskDrawer, DeskDrawer } from '../desk/DeskDrawer.tsx';
import { claudeCheckText } from '../settings/Settings.tsx';
import { DESKTOP_QUERY } from '../shared/composer-keys.ts';
import { shownStatus } from '../shared/dashboard-group.ts';
import { draftKey, getDraft, getQuote, getRepo, setDraft, setQuote, setRepo } from '../shared/drafts.ts';
import { clearToasts, getToasts } from '../shared/notify.ts';
import { playNews } from '../shared/sound.ts';
import { findPane, markPaneSeen, setAppState, setTopic, store } from '../shared/store.ts';
import { watchMessages } from '../shared/watch.ts';
import { WIDE_QUERY } from '../theme.ts';
import { quoteLine } from '../transcript/quotes.ts';
import type { AskQuestion } from '../transcript.ts';
import type { AppState, OrchestratorView, WsMessage, WsStateMessage } from '../types.ts';
import { type DeskActions, deskTopbar, resetRows, stoppedDeskTopbar, untilText, usageParts } from './DeskBar.tsx';
import { Pane } from './Pane.tsx';
import { paneViewOnState } from './pane-state.ts';
import { agentRepos } from './RepoPicker.tsx';
import { StoppedDesk } from './StoppedDesk.tsx';

vi.mock('../shared/ws.ts', () => ({
  onWsMessage: (_fn: (msg: WsMessage) => void) => () => {},
  wsSendWatch: () => {},
}));
// happy-dom has no canvas: a picked file becomes an attachment named after it, once `scaled` resolves
let scaled: Promise<void> = Promise.resolve();
vi.mock('../shared/image.ts', async (orig) => ({
  ...(await orig<typeof import('../shared/image.ts')>()),
  toAttachment: async (f: File) => {
    await scaled;
    return { mediaType: 'image/jpeg', data: f.name };
  },
}));

// The recorded headless orchestrator "pilot" (Pilot): blocked on "Which fruit?" (id 1a2b3c4d), completionSeq 3,
// 5h 35% read long ago, ctx 12.5%, warnings silent (interrupt, clear) and unknown_event, a compaction done (64% → 12.5%, its figures in compactions).
const pilot = (): OrchestratorView =>
  structuredClone(
    (
      messages.find(
        (m) => m.type === 'state' && m.state.orchestrators.some((o) => o.name === 'pilot'),
      ) as WsStateMessage
    ).state.orchestrators.find((o) => o.name === 'pilot')!,
  );
function withPilot(edit: (p: OrchestratorView) => void = () => {}): AppState {
  const s = structuredClone(recorded);
  const p = pilot();
  edit(p);
  s.orchestrators.push(p);
  return s;
}
/** A storage that keeps nothing (full, or a private window), until the test ends. A stub, not a spy on Storage's setItem:
 *  happy-dom's localStorage no longer goes through one once it has been used. */
const noStorage = (): void => {
  vi.stubGlobal('localStorage', {
    getItem: () => null,
    setItem: () => {
      throw new Error('QuotaExceededError');
    },
    removeItem: () => {},
    clear: () => {},
  });
};
const idle = (p: OrchestratorView): void => {
  p.headless!.status = 'idle';
  p.headless!.pending = null;
  p.headless!.warnings = [];
  p.headless!.compact = null;
};
const working = (p: OrchestratorView): void => {
  idle(p);
  p.headless!.status = 'working';
};
const stopped = (p: OrchestratorView): void => {
  idle(p);
  p.paneId = null;
  p.headless!.status = 'stopped';
};
/** A question as the pending one has it: its options by label alone. */
const ask = (question: string, header: string, multiSelect: boolean, ...labels: string[]): AskQuestion => ({
  question,
  header,
  multiSelect,
  options: labels.map((label) => ({ label, description: '' })),
});
const SIZE = ask('Size?', 'Size', false, 'S', 'L');
/** The recorded question ("Which fruit?"), then these. */
const asking =
  (...more: AskQuestion[]) =>
  (p: OrchestratorView): void => {
    p.headless!.pending!.questions.push(...structuredClone(more));
  };
const user = (text: string) => ({ kind: 'user' as const, text, sidechain: false, ts: null });
const ACTIONS = { clear: () => {}, stop: () => {}, reload: () => {} };

let reqs: Req[];
const flush = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};
const answer = (match: string, body: unknown, status = 200): Promise<void> => respond(reqs, match, body, status);
const posts = (action: string) => posted(reqs, `/api/orchestrators/pilot/${action}`);
const chat = (items: unknown[]): Promise<void> => answer('/transcript', { ...transcript[0], items });
/** ■, answered with the message it gives back, if any. */
async function interrupt(restore?: unknown): Promise<void> {
  await fire(() => $('#btn-desk-interrupt').click());
  await answer('POST /api/orchestrators/pilot/interrupt', { ok: true, ...(restore ? { restore } : {}) });
}

let unmount: () => Promise<void>;
let container: HTMLElement;
/** The Desk on screen, in place of one drawn before. */
async function desk(s: AppState, actions?: DeskActions): Promise<void> {
  await unmount();
  setAppState(s);
  location.hash = '#/desk/pilot';
  store.view.activePaneId = 'hl:pilot';
  store.view.deskMode = true;
  const t = deskTopbar('hl:pilot', 'pilot', actions);
  ({ container, unmount } = await render(
    <>
      <div id="tb">
        {t.left}
        {t.title}
        {t.right}
      </div>
      <Pane paneId="hl:pilot" desk={true} actions={actions} name="pilot" />
      <DeskDrawer desk="pilot" dot={null} />
      <Modals />
    </>,
  ));
  await act(
    () =>
      new Promise<void>((r) => {
        setTimeout(r, 0);
      }),
  ); // happy-dom's hashchange, on a timer: it would close a drawer opened before it
}
/** The Desk, its transcript read with these items. */
async function deskChat(items: unknown[], s = withPilot(idle)): Promise<void> {
  await desk(s);
  await chat(items);
}
/** A stopped Desk as a phone has it: its topbar's Needs you, its screen, its drawer of Desks. */
async function stoppedDesk(edit: (p: OrchestratorView) => void): Promise<void> {
  await unmount();
  setAppState(
    withPilot((p) => {
      stopped(p);
      edit(p);
    }),
  );
  ({ container, unmount } = await render(
    <>
      <div id="tb">{stoppedDeskTopbar('pilot').right}</div>
      <StoppedDesk name="pilot" />
      <DeskDrawer desk="pilot" dot={null} />
    </>,
  ));
}
const $ = <T extends HTMLElement = HTMLElement>(sel: string): T => container.querySelector<T>(sel)!;
const input = () => $<HTMLTextAreaElement>('#pane-input');
const key = draftKey('hl:pilot', 'pilot');
const thumbs = () => [...container.querySelectorAll<HTMLImageElement>('#input-images img')].map((i) => i.src);
/** Picks files on the composer's image picker (a .txt is no image). */
async function pick(...names: string[]): Promise<void> {
  const picker = $<HTMLInputElement>('#input-image-picker');
  Object.defineProperty(picker, 'files', {
    configurable: true,
    value: names.map((n) => new File(['x'], n, { type: n.endsWith('.txt') ? 'text/plain' : 'image/png' })),
  });
  await fire(() => picker.dispatchEvent(new Event('change', { bubbles: true })));
}
const needsCount = (): number =>
  Number(/· (\d+)/.exec(container.querySelector('[data-action="needs"]')?.textContent ?? '')?.[1] ?? 0);
const opts = () => [...container.querySelectorAll<HTMLButtonElement>('#headless-prompt .ask-opt:not(.ask-extra)')];
const extras = () => [...container.querySelectorAll<HTMLButtonElement>('#headless-prompt .ask-extra')];
const question = () => $('#headless-prompt .chat-prompt-q').textContent;
/** The open question's Type something. field. */
const own = () => $<HTMLTextAreaElement>('#headless-prompt-text');
const next = () => $<HTMLButtonElement>('#headless-prompt-next');
const select = () => $<HTMLSelectElement>('#desk-model');
const change = (v: string) =>
  fire(() => {
    select().value = v;
    select().dispatchEvent(new Event('change', { bubbles: true }));
  });
const chatField = () => $<HTMLTextAreaElement>('#headless-prompt-chat-text');
/** Chat about this, opened and written in. */
async function chatAbout(text: string): Promise<void> {
  await fire(() => $('#headless-prompt-chat').click());
  await type(chatField(), text);
}
/** Types into a React-controlled field (the native setter, so React sees the change). */
const type = (el: HTMLTextAreaElement, value: string): Promise<void> =>
  fire(() => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')!.set!.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });

beforeEach(() => {
  reqs = holdBridge();
  unmount = async () => {};
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  localStorage.clear();
  clearToasts();
  store.seenDone = {};
});
afterEach(async () => {
  closeDeskDrawer(); // its registry outlives a test
  // a send left in flight would stay on its way in Composer.tsx (sendingDrafts, onTheWay), which outlive the test
  await act(async () => {
    for (const q of reqs)
      if (!q.answered && q.method === 'POST' && q.url.endsWith('/send')) {
        q.answered = true;
        q.answer(200, { ok: true });
      }
    await flush();
  });
  await unmount();
  vi.unstubAllGlobals();
});

describe('the pane made for a headless orchestrator', () => {
  it("findPane has it while it runs, never in the State's workspaces; stopped, it has none", () => {
    setAppState(withPilot());
    const f = findPane('hl:pilot')!;
    assert.equal(f.ws.label, 'Pilot');
    assert.deepEqual([f.pane.agent!.status, f.pane.agent!.completionSeq], ['blocked', 3]);
    assert.ok(
      !store.appState!.workspaces.some((w) => w.tabs.some((t) => t.panes.some((p) => p.paneId.startsWith('hl:')))),
    );
    setAppState(
      withPilot((p) => {
        p.paneId = null;
        p.headless!.status = 'stopped';
      }),
    );
    assert.equal(findPane('hl:pilot'), null);
  });

  it('a done one seen on this phone shows idle, and stays seen when another pane is marked', () => {
    const s = withPilot((p) => {
      idle(p);
      p.headless!.status = 'done';
    });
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
    const s = withPilot((p) => {
      p.paneId = null;
    });
    assert.equal(orchestratorOfPane(s, 'hl:pilot')?.name, 'pilot');
    assert.deepEqual(resolveRoute('#/pane/hl%3Apilot', s, null), {
      kind: 'redirect',
      hash: '#/desk/pilot',
      replace: true,
    });
  });

  it('is watched for its transcript only, whatever the mode', () =>
    assert.deepEqual(watchMessages('hl:pilot', 'terminal', true), [
      { type: 'unwatch_pane' },
      { type: 'watch_transcript', paneId: 'hl:pilot' },
    ]));
});

describe("a headless orchestrator's Desk", () => {
  it('is the chat alone: no terminal read, no toggle or keys, empty until its transcript has a line', async () => {
    await desk(
      withPilot((p) => {
        idle(p);
        p.headless!.outbox = [];
      }),
    ); // nothing sent either (its outbox)
    // and its activity log, for its topics' dots (topics/Topics.tsx)
    assert.deepEqual(sent(reqs), ['GET /api/orchestrators/pilot/activity', 'GET /api/panes/hl%3Apilot/transcript']);
    await answer('/transcript', { available: false });
    assert.equal($('#chat-log').textContent, 'No messages yet.');
    assert.ok(
      container.querySelector('#btn-view-toggle') === null && container.querySelector('#quickkey-row') === null,
      'no terminal to toggle to, nor its keys',
    );
  });

  it('on a PC its header is the topbar: its state, then its usage, model and ⋮; under it only its warnings (its column in the sidebar has the rest)', async () => {
    const setWide = fakeMedia(WIDE_QUERY, true);
    await desk(withPilot(), ACTIONS);
    assert.ok(container.querySelector('#tb .desk-switch') === null, 'no switcher: the sidebar lists the Desks');
    assert.equal($('#tb .desk-state').textContent, 'needs you');
    assert.ok(!$('#tb').textContent!.includes('pilot'), "not its name: the Desk's column has it");
    for (const id of ['#desk-usage', '#desk-model', '#btn-desk-menu'])
      assert.ok(container.querySelector(`#tb ${id}`), `${id} in the topbar`);
    assert.ok(container.querySelector('#tb #btn-settings') === null, "⚙ is the sidebar's");
    assert.ok(
      $('#desk-status #desk-warnings') && container.querySelector('#desk-status .desk-row') === null,
      'its bar: the warnings alone',
    );
    await desk(withPilot(idle), ACTIONS);
    assert.ok(container.querySelector('#desk-status') === null, 'no warnings: no bar');
    await setWide(false);
    assert.ok(
      $('#desk-status .desk-row #btn-desk-menu') &&
        $('#desk-status #desk-usage') &&
        container.querySelector('#tb #btn-settings') === null &&
        container.querySelector('#tb #btn-desk-menu') === null,
      'a phone: the tools on its bar, ⚙ in its drawer of Desks',
    );
  });

  it('attaches picked images (thumbnails, removable), sends them with the text and clears them once sent', async () => {
    await desk(withPilot(idle));
    await pick('a.png', 'notes.txt', 'b.png');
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
    await answer(
      'POST /api/orchestrators/pilot/send',
      { error: { code: 'invalid_params', message: 'the images are over 1 MiB in all' } },
      400,
    );
    assert.deepEqual(thumbs(), ['data:image/jpeg;base64,c.png']); // kept on a failure
    assert.deepEqual(
      getToasts().map((t) => t.body),
      ['the images are over 1 MiB in all'],
    );
  });

  it('an image picked mid-send, ready in the same step as the send is answered, is the one left', async () => {
    await desk(withPilot(idle));
    await pick('a.png');
    await fire(() => $('#btn-send-enter').click());
    let ready!: () => void;
    scaled = new Promise((r) => {
      ready = r;
    });
    await pick('b.png'); // being scaled while a.png's send is on its way
    const send = reqs.find((q) => !q.answered && q.url.endsWith('/send'))!;
    send.answered = true;
    await act(async () => {
      // one render after the two: the send's answer first, then the image
      send.answer(200, { ok: true });
      await flush();
      ready();
      await flush();
    });
    scaled = Promise.resolve();
    assert.deepEqual(thumbs(), ['data:image/jpeg;base64,b.png']);
  });

  it('opens an attached image and a sent one full screen; × still removes an attached one', async () => {
    await desk(withPilot(idle));
    const png = 'data:image/png;base64,iVBORw0KGgo=';
    await chat([{ ...user(''), images: [png] }]);
    await pick('a.png');
    const shown = () =>
      [...container.querySelectorAll<HTMLImageElement>('.image-preview img')].map((i) => `${i.src} ${i.alt}`);
    await fire(() => $('#input-images [aria-label="View image"]').click());
    assert.deepEqual(shown(), ['data:image/jpeg;base64,a.png Attached image']);
    await fire(() => $('.image-preview-close').click());
    await fire(() => $('#chat-log .chat-image').click()); // the tap lands on the image inside its button
    assert.deepEqual(shown(), [`${png} image`]);
    await fire(() => $('.image-preview img').click());
    await fire(() => $('#input-images [aria-label="Remove image"]').click());
    assert.ok(container.querySelector('#input-images') === null);
  });

  it("a worker's name in a [yoicks] notice filters the chat to its topic; the agent, opened by its herdr name (from the State), or why not", async () => {
    await desk(withPilot(idle)); // p3's agent is herdr's w-review (contract.gen.ts)
    location.hash = '#/desk/pilot';
    await chat([user('[yoicks] w-review: working → done\n[yoicks] w-gone: working → done')]);
    const names = [...container.querySelectorAll<HTMLElement>('#chat-log .chat-notice-agent')];
    assert.deepEqual(
      names.map((b) => b.dataset.agent),
      ['w-review', 'w-gone'],
    );
    await fire(() => names[0].click());
    assert.deepEqual(
      store.topic,
      { desk: 'pilot', slug: 'w-review' },
      'its topic: its own name, no tag naming another',
    );
    await fire(() =>
      container.querySelector<HTMLElement>('#chat-log .chat-notice-agent[data-agent="w-gone"]')!.click(),
    );
    assert.deepEqual(store.topic, { desk: 'pilot', slug: 'w-gone' }, 'gone: its topic still');
    await fire(() => setTopic('pilot', null));
    // a name the chat has no topic of (a to-do item's worker the chat never named), or one filtered to already: the agent
    await fire(() => openAgentNamed('w-review'));
    assert.equal(location.hash, '#/pane/p3');
    location.hash = '#/desk/pilot';
    await fire(() => openAgentNamed('w-gone'));
    assert.equal(location.hash, '#/desk/pilot');
    assert.deepEqual(
      getToasts().map((t) => t.body),
      ["w-gone isn't known yet, or is gone: try again in a moment."],
      'p1, p6, p7 have no name yet',
    );
    clearToasts();
    const named = withPilot(idle);
    for (const p of named.workspaces.flatMap((w) => w.tabs.flatMap((t) => t.panes)))
      if (p.agent) p.agent.herdrName ??= `w-${p.paneId}`;
    await fire(() => setAppState(named));
    await fire(() => openAgentNamed('w-gone'));
    assert.deepEqual(
      getToasts().map((t) => t.body),
      ['No running agent is named w-gone.'],
      'every name known',
    );
  });

  it('a caption sent, then sent again with an image picked meanwhile, is a second message', async () => {
    await desk(withPilot(idle));
    await fire(() => {
      input().value = 'see this';
    });
    await fire(() => $('#btn-send-enter').click());
    await pick('a.png');
    await fire(() => $('#btn-send-enter').click());
    assert.deepEqual(posts('send'), [
      { text: 'see this' },
      { text: 'see this', images: [{ mediaType: 'image/jpeg', data: 'a.png' }] },
    ]);
    await answer('/send', { ok: true }); // the caption went first: the images are still on their way
    await fire(() => $('#btn-send-enter').click());
    assert.equal(posts('send').length, 2);
  });

  it('sends nothing while an image is still being scaled', async () => {
    await desk(withPilot(idle));
    let release = () => {};
    scaled = new Promise((r) => {
      release = r;
    });
    await pick('a.png');
    await fire(() => {
      input().value = 'see this';
    });
    assert.equal($<HTMLButtonElement>('#btn-send-enter').disabled, true);
    await fire(() => $('#btn-send-enter').click());
    assert.deepEqual(posts('send'), []);
    await act(async () => {
      release();
      await flush();
    });
    scaled = Promise.resolve();
    assert.equal($<HTMLButtonElement>('#btn-send-enter').disabled, false);
    await fire(() => $('#btn-send-enter').click());
    assert.deepEqual(posts('send'), [{ text: 'see this', images: [{ mediaType: 'image/jpeg', data: 'a.png' }] }]);
  });

  it("Needs you's popover says where its own question is answered, until it is", async () => {
    const logIn = (p: OrchestratorView): void => {
      p.todos = [item('t1', 'log in')];
    };
    await desk(withPilot(logIn));
    await fire(() => $('[data-action="needs"]').click());
    assert.equal($('[data-asks]').textContent, 'Pilot is waiting for your answer, below the chat.');
    await fire(() =>
      setAppState(
        withPilot((p) => {
          idle(p);
          logIn(p);
        }),
      ),
    );
    assert.equal(container.querySelector('[data-asks]'), null, 'answered');
  });

  it('answers its question with one POST per tap; a stale one says so and frees the options', async () => {
    await desk(withPilot());
    assert.equal(question(), 'Which fruit?');
    assert.deepEqual(
      opts().map((b) => b.textContent),
      ['1applered', '2cherry'],
    );
    await fire(() => opts()[1].click());
    await fire(() => opts()[1].click());
    assert.deepEqual(posts('answer'), [{ id: '1a2b3c4d', answers: { 'Which fruit?': 'cherry' } }]);
    await answer('POST /api/orchestrators/pilot/answer', { error: { code: 'stale_question', message: 'gone' } }, 409);
    assert.deepEqual(
      getToasts().map((t) => t.title),
      ['Question changed'],
    );
    await fire(() => opts()[0].click());
    assert.equal(posts('answer').length, 2);
    await fire(() => setAppState(withPilot(idle)));
    assert.equal(container.querySelector('#headless-prompt'), null, 'answered: the State takes it away');
  });

  it('asks several questions in turn, a multiSelect one with checks, then sends them together', async () => {
    await desk(
      withPilot((p) => {
        p.headless!.pending!.questions[0].multiSelect = true;
        asking(SIZE)(p);
      }),
    );
    assert.match($('#headless-prompt .chat-prompt-head').textContent!, /Fruit \(1\/2\)/);
    assert.equal(next().disabled, true);
    await fire(() => opts()[1].click()); // cherry, then apple: sent in the options' order
    await fire(() => opts()[0].click());
    await fire(() => next().click());
    assert.equal(question(), 'Size?');
    await fire(() => opts()[1].click());
    assert.deepEqual(posts('answer'), [{ id: '1a2b3c4d', answers: { 'Which fruit?': 'apple, cherry', 'Size?': 'L' } }]);
  });

  it("takes Enter in a question's own answer as its Next (Send on the last) on a PC; a held one and a phone's don't", async () => {
    await desk(withPilot(asking(ask('Size?', 'Size', false, 'S'))));
    const enter = async (init: KeyboardEventInit = {}): Promise<boolean> => {
      // whether it kept the newline from going in
      const ev = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...init });
      await fire(() => own().dispatchEvent(ev));
      return ev.defaultPrevented;
    };
    await fire(() => $('#headless-prompt-own').click());
    await type(own(), 'a ripe one');
    assert.equal(await enter(), false, "a phone's return key: a newline");
    vi.stubGlobal('matchMedia', () => ({ matches: true })); // a PC
    assert.equal(await enter({ repeat: true }), true, 'held: no newline either');
    assert.equal(question(), 'Which fruit?', 'neither moved on');
    assert.equal(await enter(), true);
    assert.equal(question(), 'Size?', 'Next: the second question');
    assert.deepEqual(posts('answer'), [], 'nothing sent before the last is answered');
    await fire(() => $('#headless-prompt-own').click());
    await enter(); // nothing typed: nothing
    assert.equal(question(), 'Size?');
    await type(own(), 'XL');
    await enter();
    assert.deepEqual(
      posts('answer'),
      [{ id: '1a2b3c4d', answers: { 'Which fruit?': 'a ripe one', 'Size?': 'XL' } }],
      'Send: all of them',
    );
  });

  it("types a question's own answer under its options: that question's alone, a multiSelect's with its checks", async () => {
    await desk(withPilot(asking(ask('Size?', 'Size', true, 'S', 'L'), ask('When?', 'When', false, 'now'))));
    // as Claude Code's TUI numbers them: the options, then Type something., then Chat about this
    assert.deepEqual(
      extras().map((b) => b.textContent),
      ['3Type something.', '4Chat about thisWrite about it below instead of answering'],
    );
    assert.ok(container.querySelector('#headless-prompt-next') === null, 'a single choice needs no Next until typing');
    await fire(() => $('#headless-prompt-own').click());
    assert.equal(next().disabled, true, 'nothing typed yet');
    await type(own(), '  a ripe one  ');
    await fire(() => next().click());
    // the next question starts with its own empty field, closed
    assert.equal(question(), 'Size?');
    assert.equal(container.querySelector('#headless-prompt-text'), null);
    assert.equal($('#headless-prompt-own').textContent, 'Type something');
    await fire(() => opts()[1].click());
    await fire(() => $('#headless-prompt-own').click());
    assert.equal(own().value, '');
    await type(own(), 'XL');
    await fire(() => next().click());
    await fire(() => opts()[0].click());
    assert.deepEqual(posts('answer'), [
      { id: '1a2b3c4d', answers: { 'Which fruit?': 'a ripe one', 'Size?': 'L, XL', 'When?': 'now' } },
    ]);
  });

  // a question put off: the State's headless.deferred (the open one moved there)
  const putOff = (p: OrchestratorView): void => {
    const q = p.headless!.pending!;
    idle(p);
    p.headless!.deferred = [q];
  };
  const later = (id = '1a2b3c4d') => $(`[data-deferred="${id}"]`);
  const laterOpts = () => [...later().querySelectorAll<HTMLButtonElement>('.ask-opt')];
  const laterAct = (action: string): Promise<void> =>
    fire(() => later().querySelector<HTMLElement>(`[data-action="question-${action}"]`)!.click());

  it('puts its question off with Answer later: one POST, then it waits as a line above the composer, free again', async () => {
    await desk(withPilot());
    assert.equal(input().disabled, true, 'its question open: the composer is locked');
    await fire(() => $('#headless-prompt-later').click());
    await fire(() => $('#headless-prompt-later').click());
    assert.deepEqual(posts('answer'), [{ id: '1a2b3c4d', defer: true }], 'once');
    await answer('POST /api/orchestrators/pilot/answer', { ok: true });
    assert.ok(
      container.querySelector('#headless-prompt[data-minimized]') !== null,
      'out of the way before the State says so',
    );
    await fire(() => setAppState(withPilot(putOff)));
    assert.ok(container.querySelector('#headless-prompt') === null, 'no open question');
    assert.ok(later().hasAttribute('data-minimized'));
    assert.match(later().textContent!, /^⏳ Later: Which fruit\?/);
    assert.equal(input().disabled, false, 'the composer is free');
    assert.ok(container.querySelector('#composer-locked') === null);
    // a refusal (answered or withdrawn meanwhile) says so, and the panel is usable again
    await desk(
      withPilot((p) => {
        p.headless!.pending!.id = 'q2';
      }),
    );
    await fire(() => $('#headless-prompt-later').click());
    await answer('POST /api/orchestrators/pilot/answer', { error: { code: 'stale_question', message: 'gone' } }, 409);
    assert.deepEqual(
      getToasts().map((t) => t.title),
      ['Question changed'],
    );
    assert.ok(container.querySelector('#headless-prompt[data-minimized]') === null, 'still in full');
    assert.equal($<HTMLButtonElement>('#headless-prompt-later').disabled, false);
  });

  it("asks for a use of one of the Desk's own tools with no Answer later, which the composer's line leaves out too", async () => {
    await desk(
      withPilot((p) => {
        p.headless!.pending = structuredClone(permission)!;
      }),
    );
    assert.equal(question(), 'make test');
    assert.match($('#headless-prompt .chat-prompt-head').textContent!, /mcp__shell__run/);
    assert.ok(container.querySelector('#headless-prompt-later') === null, "it can't be put off");
    assert.equal(
      $('#composer-locked').textContent!.trim(),
      'Answer the question above or press Chat about this to write about it.',
    );
  });

  it('answers a question put off as an open one (the same POST), or dismisses it; it comes as its line, with no Chat about this', async () => {
    await desk(
      withPilot((p) => {
        asking(SIZE)(p);
        putOff(p);
      }),
    );
    assert.match(later().textContent!, /^⏳ Later: Which fruit\? \(\+1\)/);
    assert.equal(laterOpts().length, 0, 'as its line until tapped');
    await laterAct('expand');
    assert.match(later().querySelector('.chat-prompt-head')!.textContent!, /Later · Fruit \(1\/2\)/);
    assert.deepEqual(
      laterOpts().map((b) => b.textContent),
      ['1applered', '2cherry', '3Type something.', '✕DismissNo answer needed any more: the orchestrator is told'],
    );
    // (its steps' radios have the ids Mantine gives each of them: none of the open question's)
    assert.ok(
      later().id === '' && later().querySelector('[id^="headless-prompt"]') === null,
      "no ids: they are the open question's",
    );
    assert.equal(
      later().querySelectorAll('[data-action="question-steps"] input').length,
      2,
      'its steps, as an open one has',
    );
    await fire(() => laterOpts()[1].click());
    await laterAct('own');
    await type(later().querySelector<HTMLTextAreaElement>('textarea')!, 'XL');
    await laterAct('next');
    assert.deepEqual(posts('answer'), [{ id: '1a2b3c4d', answers: { 'Which fruit?': 'cherry', 'Size?': 'XL' } }]);
    // refused (another question came first: the bridge would leave it behind that one): it stays as it is, to send again
    await answer(
      'POST /api/orchestrators/pilot/answer',
      { error: { code: 'question_pending', message: 'a question waits for its answer' } },
      409,
    );
    assert.deepEqual(
      getToasts().map((t) => [t.title, t.body]),
      [['Answer failed', 'a question waits for its answer']],
    );
    assert.match(later().querySelector('.chat-prompt-head')!.textContent!, /Later · Size \(2\/2\)/, 'where it was');
    assert.equal(later().querySelector<HTMLTextAreaElement>('textarea')!.value, 'XL', 'what was typed kept');
    await laterAct('next');
    assert.deepEqual(
      posts('answer')[1],
      { id: '1a2b3c4d', answers: { 'Which fruit?': 'cherry', 'Size?': 'XL' } },
      'sent again as it was',
    );
    await answer(
      'POST /api/orchestrators/pilot/answer',
      { error: { code: 'question_pending', message: 'a question waits for its answer' } },
      409,
    );
    clearToasts();
    // Dismiss asks first: it can't be taken back (and stands where Chat about this did, were the question put off under the finger)
    await laterAct('dismiss');
    assert.match(document.body.textContent!, /Dismiss this question\?/);
    await fire(() => document.querySelector<HTMLElement>('#cf-cancel')!.click());
    assert.equal(posts('answer').length, 2, 'cancelled: nothing sent');
    await laterAct('dismiss');
    await fire(() => document.querySelector<HTMLElement>('#cf-ok')!.click());
    assert.deepEqual(posts('answer').slice(2), [{ id: '1a2b3c4d', dismiss: true }]);
    await answer('POST /api/orchestrators/pilot/answer', { ok: true });
    await fire(() => setAppState(withPilot(idle)));
    assert.ok(container.querySelector('[data-deferred]') === null, 'the State takes it away');
  });

  it('keeps the panel as it is when the bridge puts its question off under the finger; what Chat about this had goes to the composer', async () => {
    await desk(withPilot(asking(SIZE)));
    const panel = $('#headless-prompt');
    await fire(() => opts()[1].click()); // cherry: on to 2/2
    await chatAbout('how big is L?');
    await fire(() =>
      setAppState(
        withPilot((p) => {
          asking(SIZE)(p);
          putOff(p);
        }),
      ),
    ); // a wake-up waited behind it for a minute
    assert.ok(later() === panel, 'the same element, in full');
    assert.match(later().querySelector('.chat-prompt-head')!.textContent!, /Later · Size \(2\/2\)/, 'where it was');
    assert.deepEqual(
      laterOpts().map((b) => b.textContent),
      ['1S', '2L', '3Type something.', '✕DismissNo answer needed any more: the orchestrator is told'],
    );
    assert.deepEqual(
      [input().disabled, input().value],
      [false, 'how big is L?'],
      'written about it and unsent: in the composer, free again',
    );
    assert.ok(document.activeElement === input(), 'the typing goes on there');
    await fire(() => laterOpts()[1].click());
    assert.deepEqual(
      posts('answer'),
      [{ id: '1a2b3c4d', answers: { 'Which fruit?': 'cherry', 'Size?': 'L' } }],
      'the answer so far, with the rest',
    );
  });

  it('leaves a message about the question that is on its way as it is put off: not copied to the composer, the panel free again; failing then, it is kept', async () => {
    await desk(withPilot());
    await chatAbout('why cherry?');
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
    await desk(
      withPilot((p) => {
        p.headless!.pending!.id = 'q3';
      }),
    );
    await chatAbout('and apple?');
    await fire(() => $('#headless-prompt-chat-send').click());
    await fire(() =>
      setAppState(
        withPilot((p) => {
          p.headless!.pending!.id = 'q3';
          putOff(p);
        }),
      ),
    );
    await answer('POST /api/orchestrators/pilot/send', { error: { code: 'write_failed', message: 'no' } }, 502);
    assert.equal(input().value, 'and apple?', 'not sent after all: kept');
  });

  it('holds a question put off as its line while another is open, and counts it on Needs you', async () => {
    const both = (p: OrchestratorView): void => {
      p.headless!.deferred = [{ id: 'old1', questions: [ask('Deploy\nnow?', 'Deploy', false, 'yes')] }];
    };
    await desk(withPilot(both));
    // one box, column-reverse (it scrolls from its end): the open one first in the DOM, last on screen
    assert.ok(
      $('#headless-prompt').parentElement === $('[data-questions]') &&
        later('old1').parentElement === $('[data-questions]'),
    );
    assert.ok(
      $('#headless-prompt').compareDocumentPosition(later('old1')) & Node.DOCUMENT_POSITION_FOLLOWING,
      'above the open one on screen',
    );
    assert.match(later('old1').textContent!, /^⏳ Later: Deploy now\?$/);
    assert.equal(
      later('old1').querySelector<HTMLButtonElement>('[data-action="question-expand"]')!.disabled,
      true,
      'the open one first',
    );
    assert.deepEqual(
      opts().map((b) => b.textContent),
      ['1applered', '2cherry'],
      "the open question's options alone",
    );
    assert.equal(input().disabled, true);
    // the open one answered: the other can be opened
    await fire(() =>
      setAppState(
        withPilot((p) => {
          both(p);
          idle(p);
          p.headless!.deferred = [{ id: 'old1', questions: pilot().headless!.pending!.questions }];
        }),
      ),
    );
    assert.equal(later('old1').querySelector<HTMLButtonElement>('[data-action="question-expand"]')!.disabled, false);
    const one = needsCount();
    await fire(() => $('[data-action="needs"]').click());
    assert.equal($('[data-put-off]').textContent, 'A question waits for your answer later, below the chat.');
    assert.ok(container.querySelector('[data-asks]') === null, 'nothing open');
    await fire(() => setAppState(withPilot(idle)));
    assert.equal(needsCount(), one - 1, 'it counted');
  });

  describe('several questions: back to an earlier one', () => {
    const three = asking(ask('Size?', 'Size', true, 'S', 'L'), ask('When?', 'When', false, 'now', 'later'));
    const steps = () => [...container.querySelectorAll<HTMLInputElement>('#headless-prompt-steps input')];
    // each step: its header, whether it has an answer, whether it can be gone to; and the one on show
    const shown = (): string =>
      steps()
        .map((s) => `${s.checked ? '>' : ''}${s.labels![0].textContent}${s.disabled ? ' (off)' : ''}`)
        .join(' | ');
    const pressed = () => opts().map((b) => b.getAttribute('aria-pressed') === 'true');
    const back = () => $<HTMLButtonElement>('#headless-prompt-back');
    // which of Back and Next show, and whether each can be pressed: none where it has nothing to do
    const nav = (): string =>
      ['back', 'next']
        .map((id) => container.querySelector<HTMLButtonElement>(`#headless-prompt-${id}`))
        .map((b) => (b ? `${b.textContent}${b.disabled ? ' (off)' : ''}` : '-'))
        .join(' | ');
    const fail = (): Promise<void> =>
      answer('POST /api/orchestrators/pilot/answer', { error: { code: 'internal', message: 'boom' } }, 500);

    it('a single question has no steps and no Back', async () => {
      await desk(withPilot());
      assert.ok(
        container.querySelector('#headless-prompt-steps') === null &&
          container.querySelector('#headless-prompt-back') === null,
      );
    });

    it('a single question whose tap was not sent shows as not answered again: it has no Send to try it with', async () => {
      await desk(withPilot());
      await fire(() => opts()[1].click());
      assert.deepEqual(pressed(), [false, true], 'on its way: the tapped one');
      await fail();
      assert.deepEqual(
        [getToasts().map((t) => t.title), pressed(), nav()],
        [['Answer failed'], [false, false], '- | -'],
      );
      await fire(() => opts()[1].click());
      assert.equal(posts('answer').length, 2, 'another tap sends it');
      await fail();
      // the same for a tap made with Type something. open; what was typed there is kept
      await fire(() => $('#headless-prompt-own').click());
      await type(own(), 'a ripe one');
      await fire(() => opts()[0].click());
      assert.equal(posts('answer').length, 3);
      await fail();
      assert.deepEqual([pressed(), nav()], [[false, false], '- | -']);
      await fire(() => $('#headless-prompt-own').click());
      assert.deepEqual([own().value, nav()], ['a ripe one', '- | Send'], 'a typed answer has its Send');
      await fire(() => next().click());
      await fail();
      assert.deepEqual([own().value, nav()], ['a ripe one', '- | Send'], 'and stays for it');
    });

    it('Back and the steps show each question as it was left, a typed answer too; a changed one is what is sent, all at the end', async () => {
      await desk(withPilot(three));
      assert.deepEqual(
        [$('#headless-prompt-steps').getAttribute('role'), $('#headless-prompt-steps').getAttribute('aria-label')],
        ['radiogroup', 'Questions'],
      );
      assert.equal(shown(), '>Fruit | Size (off) | When (off)', 'no step past a question without an answer');
      assert.deepEqual(
        steps().map((s) => s.labels![0].querySelector('[title]')!.getAttribute('title')),
        ['Fruit', 'Size', 'When'],
        'a header cut short is whole in its title',
      );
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
      assert.deepEqual(
        [question(), own().value, $('#headless-prompt-own').getAttribute('aria-pressed')],
        ['Which fruit?', 'a ripe one', 'true'],
      );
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
      assert.deepEqual(posts('answer'), [
        { id: '1a2b3c4d', answers: { 'Which fruit?': 'cherry', 'Size?': 'L, XL', 'When?': 'now' } },
      ]);
      assert.ok(
        steps().every((s) => s.disabled),
        'on its way: nothing to change',
      );
      assert.equal(nav(), '← Back (off) | Send (off)');
    });

    it('an answer taken back closes the steps after it; a Send that failed keeps the answers for another', async () => {
      await desk(withPilot(three));
      await fire(() => opts()[0].click()); // apple
      await fire(() => opts()[0].click()); // S
      await fire(() => next().click());
      await fire(() => opts()[1].click()); // later: sent
      await fail();
      assert.deepEqual(
        getToasts().map((t) => t.title),
        ['Answer failed'],
      );
      assert.deepEqual(
        [question(), pressed(), shown()],
        ['When?', [false, true], '✓ answered: Fruit | ✓ answered: Size | >✓ answered: When'],
        'as they were',
      );
      await fire(() => steps()[1].click());
      await fire(() => opts()[0].click()); // S unchecked: no answer
      assert.equal(shown(), '✓ answered: Fruit | >Size | ✓ answered: When (off)');
      assert.equal(next().disabled, true);
      await fire(() => opts()[1].click()); // L
      await fire(() => next().click());
      await fire(() => next().click()); // Send, the last one's answer as it was
      assert.deepEqual(posts('answer').at(-1), {
        id: '1a2b3c4d',
        answers: { 'Which fruit?': 'apple', 'Size?': 'L', 'When?': 'later' },
      });
    });

    it('Chat about this sends the answers the questions have now, a later one too; an option without a label is off, no answer', async () => {
      await desk(
        withPilot((p) => {
          three(p);
          for (const q of p.headless!.pending!.questions.slice(1)) q.options[0].label = '';
        }),
      );
      await fire(() => opts()[0].click()); // apple
      await fire(() => opts()[0].click()); // a check without a label: off, no part of the answer
      assert.deepEqual([opts()[0].disabled, pressed(), next().disabled], [true, [false, false], true]);
      await fire(() => opts()[1].click()); // L
      await fire(() => back().click());
      await fire(() => opts()[1].click()); // cherry instead: on to Size
      await fire(() => steps()[0].click());
      await chatAbout('why?');
      await fire(() => $('#headless-prompt-chat-send').click());
      assert.deepEqual(posts('send'), [
        { text: 'why?', question: '1a2b3c4d', answers: { 'Which fruit?': 'cherry', 'Size?': 'L' } },
      ]);
      await answer('POST /api/orchestrators/pilot/send', { error: { code: 'internal', message: 'boom' } }, 500); // the panel is free again
      await fire(() => steps()[2].click());
      await fire(() => opts()[0].click()); // the one without a label
      assert.deepEqual([question(), nav(), posts('answer')], ['When?', '← Back | -', []], 'nothing to send for it');
    });

    it('the focus, when it was in the panel, is on the step shown as the question changes: a keyboard goes on from there', async () => {
      await desk(withPilot(three));
      const current = () => steps().find((s) => s.checked)!;
      await fire(() => {
        opts()[0].focus();
        opts()[0].click();
      }); // Enter on apple: its button goes with the question
      assert.ok(document.activeElement === current() && current() === steps()[1], 'on the second step');
      await fire(() => {
        back().focus();
        back().click();
      });
      assert.ok(nav() === '- | Next' && document.activeElement === steps()[0], 'no Back on the first');
      await fire(() => {
        next().focus();
        next().click();
      });
      assert.ok(document.activeElement === steps()[1], 'Next is off until the second has an answer');
      await fire(() => {
        opts()[0].focus();
        opts()[0].click();
      }); // S, a check: nothing moves
      assert.ok(document.activeElement === opts()[0]);
      await fire(() => {
        next().focus();
        next().click();
      }); // the third has no answer: no Send yet
      assert.ok(document.activeElement === steps()[2]);
      await fire(() => {
        back().focus();
        back().click();
      }); // Back stays on, but under the options: out of view at the panel's top
      assert.ok(!back().disabled && document.activeElement === steps()[1]);
      await fire(() => {
        steps()[1].blur();
        back().click();
      }); // the focus elsewhere (a tap): none taken
      assert.ok(question() === 'Which fruit?' && !$('#headless-prompt').contains(document.activeElement));
    });
  });

  it('minimizes its questions to one line above the composer and back as they were; kept while open, a new question comes in full', async () => {
    const three = asking(SIZE, ask('When?', 'When', false, 'now'));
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
    await desk(withPilot(three)); // the Desk again, the same question open
    assert.ok(container.querySelector('#headless-prompt[data-minimized]') !== null, 'still minimized');
    await fire(() =>
      setAppState(
        withPilot((p) => {
          three(p);
          p.headless!.pending!.id = 'q2';
        }),
      ),
    );
    assert.ok(container.querySelector('#headless-prompt[data-minimized]') === null, 'a new question comes in full');
    await fire(() => opts()[0].click());
    await fire(() => opts()[0].click());
    await fire(() => opts()[0].click());
    assert.deepEqual(
      posts('answer'),
      [{ id: 'q2', answers: { 'Which fruit?': 'apple', 'Size?': 'S', 'When?': 'now' } }],
      'one per question, then together',
    );
  });

  describe('its composer, while its question is open', () => {
    const enter = (): Promise<void> =>
      fire(() => {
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
      assert.deepEqual(
        [input().disabled, input().value, $<HTMLButtonElement>('#btn-send-enter').disabled],
        [true, 'and run the tests', true],
      );
      assert.equal(
        $('#composer-locked').textContent!.trim(),
        'Answer the question above, press Chat about this to write about it, or Answer later to go on without it.',
      );
      await fire(() => setAppState(withPilot(idle))); // answered
      assert.ok(container.querySelector('#composer-locked') === null, 'unlocked');
      await enter();
      assert.deepEqual(posts('send'), [{ text: 'and run the tests' }]);
    });

    it('one sent before the State shows the question is refused by the bridge (409): kept, and it says why', async () => {
      await desk(withPilot(idle));
      await type(input(), 'hello');
      await fire(() => $('#btn-send-enter').click());
      await answer(
        'POST /api/orchestrators/pilot/send',
        { error: { code: 'question_pending', message: 'a question waits' } },
        409,
      );
      assert.equal(input().value, 'hello');
      assert.deepEqual(
        getToasts().map((t) => t.title),
        ['Not sent: a question came first'],
      );
      await fire(() => setAppState(withPilot()));
      assert.deepEqual([input().disabled, input().value, getDraft(key)], [true, 'hello', 'hello']);
    });

    describe('Chat about this', () => {
      const chat = (): Promise<void> => fire(() => $('#headless-prompt-chat').click());
      const send = (): Promise<void> => fire(() => $('#headless-prompt-chat-send').click());
      const key_ = (k: string, init: KeyboardEventInit = {}): Promise<void> =>
        fire(() => {
          chatField().dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...init }));
        });

      it("opens a field of its own under the question, the composer's draft and images as they were; its message names the question, with the panel's answers so far", async () => {
        setDraft(key, 'my draft');
        await desk(withPilot(idle));
        await pick('a.png');
        await fire(() => setAppState(withPilot(asking(ask('Size?', 'Size', false, 'S')))));
        const untouched = (why: string): void =>
          assert.deepEqual(
            [input().disabled, input().value, getDraft(key), thumbs().length],
            [true, 'my draft', 'my draft', 1],
            why,
          );
        untouched('locked by the question');
        await fire(() => opts()[1].click()); // cherry: answered so far
        assert.ok(container.querySelector('#headless-prompt-chat-text') === null, 'no field until asked for');
        await chat();
        assert.ok(document.activeElement === chatField(), 'its own field, focused');
        assert.ok($('#headless-prompt').contains(chatField()), 'in the question panel');
        assert.deepEqual(
          [chatField().value, chatField().placeholder, $('#headless-prompt-chat').getAttribute('aria-pressed')],
          ['', 'Write about the question…', 'true'],
        );
        assert.equal($<HTMLButtonElement>('#headless-prompt-chat-send').disabled, true, 'nothing written yet');
        untouched('opening it');
        await type(chatField(), '  why S?  ');
        untouched('typing in it');
        assert.deepEqual([posts('answer'), posts('send')], [[], []], 'nothing declined until it is sent');
        await send();
        assert.deepEqual(posts('send'), [
          { text: 'why S?', question: '1a2b3c4d', answers: { 'Which fruit?': 'cherry' } },
        ]);
        assert.deepEqual(
          [chatField().disabled, $<HTMLButtonElement>('#headless-prompt-chat-send').disabled],
          [true, true],
          'on its way: once',
        );
        await send();
        assert.equal(posts('send').length, 1);
        await answer('POST /api/orchestrators/pilot/send', { ok: true });
        untouched('sent');
        await fire(() => setAppState(withPilot(idle))); // the bridge declined the question
        assert.deepEqual(
          [input().disabled, input().value, getDraft(key), thumbs().length],
          [false, 'my draft', 'my draft', 1],
          'the draft as it was, to go on with',
        );
      });

      it('Enter in it sends on a PC; Escape, or the option again, closes it with what was written kept', async () => {
        await desk(withPilot());
        await chatAbout('why?');
        vi.stubGlobal('matchMedia', () => ({ matches: true })); // a PC
        await key_('Escape', { isComposing: true }); // an IME's own Escape
        assert.ok(container.querySelector('#headless-prompt-chat-text') !== null, 'still open');
        await key_('Escape');
        assert.ok(container.querySelector('#headless-prompt-chat-text') === null, 'closed');
        assert.ok(document.activeElement === $('#headless-prompt-chat'), 'the focus back on its option');
        assert.equal($('#headless-prompt-chat').getAttribute('aria-pressed'), 'false');
        await chat();
        assert.equal(chatField().value, 'why?', 'what was written is still there');
        await chat(); // the option again: closed
        assert.ok(container.querySelector('#headless-prompt-chat-text') === null);
        await chat();
        await key_('Enter');
        assert.deepEqual(posts('send'), [{ text: 'why?', question: '1a2b3c4d' }]);
        // Type something.'s field closes the same ways, a single choice's too
        await desk(withPilot());
        const typeOwn = (): Promise<void> => fire(() => $('#headless-prompt-own').click());
        await typeOwn();
        await type(own(), 'a ripe one');
        await fire(() => own().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
        assert.ok(
          container.querySelector('#headless-prompt-text') === null &&
            document.activeElement === $('#headless-prompt-own'),
        );
        assert.equal($('#headless-prompt-own').getAttribute('aria-pressed'), 'false');
        await typeOwn();
        assert.deepEqual([own().value, $('#headless-prompt-own').getAttribute('aria-pressed')], ['a ripe one', 'true']);
        await typeOwn(); // the option again
        assert.ok(
          container.querySelector('#headless-prompt-text') === null &&
            container.querySelector('#headless-prompt-next') === null,
        );
      });

      it("the question gone while an agent's drawer covers its Desk: what was written is in the Desk's composer, after its draft, and stays as it is typed on", async () => {
        setDraft(key, 'my draft');
        await desk(withPilot());
        await chatAbout('half written');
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
        await chatAbout('why?');
        await send();
        await answer('POST /api/orchestrators/pilot/send', { error: { code: 'x', message: 'down' } }, 500);
        assert.deepEqual(
          getToasts().map((t) => t.title),
          ['Send failed'],
        );
        assert.deepEqual([chatField().value, chatField().disabled, getDraft(key)], ['why?', false, '']);
        await send();
        assert.equal(posts('send').length, 2);
      });

      it('written and not sent as the question goes, or the Desk is left: after the draft, never in its place; cancelled or sent, not', async () => {
        setDraft(key, 'my draft');
        await desk(withPilot());
        await chatAbout('half written');
        await fire(() => setAppState(withPilot(idle))); // answered elsewhere while writing about it
        assert.deepEqual([input().value, getDraft(key)], ['my draft\n\nhalf written', 'my draft\n\nhalf written']);
        // the Desk left
        setDraft(key, 'my draft');
        await desk(withPilot());
        await chatAbout('half written');
        await unmount();
        assert.equal(getDraft(key), 'my draft\n\nhalf written');
        // on its way as the Desk is left: only once it fails
        setDraft(key, 'my draft');
        await desk(withPilot());
        await chatAbout('on its way');
        await send();
        await unmount();
        unmount = async () => {};
        assert.equal(getDraft(key), 'my draft');
        await answer('POST /api/orchestrators/pilot/send', { error: { code: 'x', message: 'down' } }, 500);
        assert.equal(getDraft(key), 'my draft\n\non its way');
        // sent, the question going before the send answers: the draft alone
        setDraft(key, 'my draft');
        await desk(withPilot());
        await chatAbout('about it');
        await send();
        await fire(() => setAppState(withPilot(idle)));
        await answer('POST /api/orchestrators/pilot/send', { ok: true });
        assert.deepEqual([input().value, getDraft(key)], ['my draft', 'my draft']);
        // closed (Escape) before the question went: dropped with it
        await fire(() =>
          setAppState(
            withPilot((p) => {
              p.headless!.pending!.id = 'q2';
            }),
          ),
        );
        await chatAbout('never mind');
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
        await type(chatField(), 'half written');
        await fire(() => setAppState(withPilot(idle)));
        assert.equal(input().value, 'my draft\n\nhalf written');
      });
    });
  });

  it('says how many posts are unread over what its chat shows: a tap goes to them, its ✕ marks them all as read', async () => {
    // happy-dom lays nothing out: every post is over the chat's top edge
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      return new DOMRect(0, this.id === 'chat-log' ? 100 : 0);
    });
    onTestFinished(() => void vi.restoreAllMocks());
    const read = withPilot((p) => {
      idle(p);
      p.activity.read = { at: 5, n: 1 };
    });
    await deskChat(
      ['Old.', 'New.\n\n---\n\nNewer.'].map((text, i) => ({ kind: 'assistant', text, sidechain: false, ts: 5 + i })),
      read,
    );
    assert.equal($('[data-unread]').textContent, '↑ 2 new✕');
    await fire(() => $('[data-unread] button').click());
    await fire(() => $('[aria-label="Mark all as read"]').click());
    assert.deepEqual([posts('activity/seen'), $('[data-unread]')], [[{ read: { at: 6, n: 2 } }], null]);
  });
  it('has ■ on the typing bubble of its chat while it works', async () => {
    await desk(withPilot(working));
    await fire(() => $('#btn-desk-interrupt').click());
    assert.deepEqual(posts('interrupt'), [{}]);
  });

  describe('■ brings the message it gives back (the one just sent) into the composer again', () => {
    beforeEach(() => desk(withPilot(working)));
    const sendSecond = async (): Promise<void> => {
      await type(input(), 'second');
      await fire(() => $('#btn-send-enter').click()); // on its way (an image's upload takes a while)
    };

    it('into an empty composer, focused to edit; with nothing given back it stays as it is', async () => {
      await interrupt({ text: 'deploy it' });
      assert.deepEqual([input().value, getDraft(key)], ['deploy it', 'deploy it']);
      assert.ok(document.activeElement === input(), 'focused');
      assert.deepEqual([input().selectionStart, input().selectionEnd], [9, 9], 'the caret at its end');
      assert.deepEqual(getToasts(), [], 'the field shows it: no toast');
      await interrupt(); // a turn yoicks began, or one that had ended
      assert.deepEqual([input().value, getDraft(key)], ['deploy it', 'deploy it']);
    });

    it('after a draft, never in its place, and says so', async () => {
      await type(input(), 'my draft');
      await interrupt({ text: 'deploy it' });
      assert.deepEqual([input().value, getDraft(key)], ['my draft\n\ndeploy it', 'my draft\n\ndeploy it']);
      assert.deepEqual(
        getToasts().map((t) => t.title),
        ['Your message is back'],
      );
    });

    it('a message still on its way is no draft: once sent it goes from the composer, and the one given back is what is left', async () => {
      await sendSecond();
      await interrupt({ text: 'first' }); // answered before it
      assert.equal(input().value, 'second\n\nfirst');
      assert.deepEqual(getToasts(), [], 'no draft was there');
      input().setSelectionRange(10, 10); // the user is at it already: in "first", after "fi"
      await answer('POST /api/orchestrators/pilot/send', { ok: true });
      assert.deepEqual([input().value, getDraft(key)], ['first', 'first'], 'sent: never sent again');
      assert.deepEqual(
        [input().selectionStart, input().selectionEnd],
        [2, 2],
        'the caret where it was in what is left',
      );
      await fire(() => $('#btn-send-enter').click());
      assert.deepEqual(posts('send'), [{ text: 'second' }, { text: 'first' }]);
    });

    it('a message on its way that then fails stays, before the one given back: nothing is lost', async () => {
      await sendSecond();
      await interrupt({ text: 'first' });
      await answer('POST /api/orchestrators/pilot/send', { error: { code: 'error', message: 'offline' } }, 502);
      assert.deepEqual([input().value, getDraft(key)], ['second\n\nfirst', 'second\n\nfirst']);
      assert.deepEqual(
        getToasts().map((t) => t.title),
        ['Send failed'],
      );
    });

    it('the two sent together while the first is still on its way: each send takes what it sent, and nothing is left', async () => {
      await sendSecond();
      await interrupt({ text: 'first' });
      await fire(() => $('#btn-send-enter').click()); // the field as it is now, before the first is answered
      assert.deepEqual(posts('send'), [{ text: 'second' }, { text: 'second\n\nfirst' }]);
      await answer('POST /api/orchestrators/pilot/send', { ok: true });
      assert.equal(input().value, 'second\n\nfirst', "the newer send's, until it is answered");
      await answer('POST /api/orchestrators/pilot/send', { ok: true });
      assert.deepEqual([input().value, getDraft(key)], ['', '']);
    });

    it('a Desk left and opened again while the message is on its way: once sent, it goes from the new composer too', async () => {
      await sendSecond();
      await fire(() => $('#btn-desk-interrupt').click());
      await unmount();
      await answer('POST /api/orchestrators/pilot/interrupt', { ok: true, restore: { text: 'first' } });
      await desk(withPilot(working));
      assert.equal(input().value, 'second\n\nfirst');
      await answer('POST /api/orchestrators/pilot/send', { ok: true });
      assert.deepEqual([input().value, getDraft(key)], ['first', 'first']);
    });

    it("its quote is the composer's again; beside another quote it stays in the text, as it was sent", async () => {
      await interrupt({ text: '> Replying to your message: The PR is ready\n\nmerge it' });
      assert.equal($('#composer-quote').dataset.quoteOf, 'you');
      assert.deepEqual([input().value, getQuote(key)], ['merge it', '> Replying to your message: The PR is ready']);
      await interrupt({ text: '> To-do: review it (id t1)\n\nwhich one?' });
      assert.equal(getQuote(key), '> Replying to your message: The PR is ready', 'the quote on show stays');
      assert.equal(input().value, 'merge it\n\n> To-do: review it (id t1)\n\nwhich one?');
    });

    it('its images are attached again, after those there, over the limits too', async () => {
      const img = (data: string) => ({ mediaType: 'image/jpeg', data });
      await interrupt({ text: '', images: [img('a'), img('b')] });
      assert.deepEqual(thumbs(), ['data:image/jpeg;base64,a', 'data:image/jpeg;base64,b']);
      assert.deepEqual([input().value, getDraft(key)], ['', '']);
      await interrupt({ text: 'look', images: [img('c'), img('d'), img('e')] });
      assert.deepEqual(
        thumbs().map((s) => s.slice(-1)),
        ['a', 'b', 'c', 'd', 'e'],
      );
    });

    it('two messages coming back before the composer is drawn again both keep their images', async () => {
      await fire(() => {
        $('#btn-desk-interrupt').click();
        $('#btn-desk-interrupt').click();
      });
      const open = reqs.filter((q) => !q.answered && q.url.endsWith('/interrupt'));
      for (const r of open) r.answered = true;
      await act(async () => {
        // both answers in one step: one render after the two
        open[0].answer(200, { ok: true, restore: { text: '', images: [{ mediaType: 'image/jpeg', data: 'a' }] } });
        open[1].answer(200, { ok: true, restore: { text: '', images: [{ mediaType: 'image/jpeg', data: 'b' }] } });
        await flush();
      });
      assert.deepEqual(
        thumbs().map((s) => s.slice(-1)),
        ['a', 'b'],
      );
    });

    it('a Desk left before the answer keeps it as its draft, after the one it had', async () => {
      await type(input(), 'my draft');
      await fire(() => $('#btn-desk-interrupt').click());
      await unmount();
      unmount = async () => {};
      await answer('POST /api/orchestrators/pilot/interrupt', { ok: true, restore: { text: 'deploy it' } });
      assert.equal(getDraft(key), 'my draft\n\ndeploy it');
    });
  });

  describe('Escape in the composer on a PC takes back the message just sent from it', () => {
    const STOP = 'POST /api/orchestrators/pilot/interrupt';
    beforeEach(async () => {
      fakeMedia(DESKTOP_QUERY, true);
      await desk(withPilot(working), ACTIONS);
      input().focus();
      await type(input(), 'merge it');
      await fire(() =>
        input().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })),
      );
      await answer('POST /api/orchestrators/pilot/send', { ok: true });
    });
    const esc = (init: KeyboardEventInit = {}) =>
      fire(() =>
        input().dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true, ...init }),
        ),
      );
    const focused = () => document.activeElement === input();

    it('its words are the composer’s again; the next Escape leaves it for j and k', async () => {
      await esc();
      assert.deepEqual(posts('interrupt'), [{ unanswered: true }]);
      await answer(STOP, { ok: true, restore: { text: 'merge it' } });
      assert.ok(input().value === 'merge it' && focused());
      await esc();
      assert.ok(!focused());
      assert.equal(posts('interrupt').length, 1);
    });

    it('one answered by then stays, and Escape leaves the composer', async () => {
      await esc();
      await answer(STOP, { ok: true });
      assert.ok(!focused() && !input().value);
    });

    it.each([
      [
        'typed and taken out again',
        async () => {
          await type(input(), 'and');
          await type(input(), '');
        },
      ],
      ['quoted', () => fire(() => setQuote(key, '> Replying to your message: The PR is ready'))],
    ])('nothing once something was %s', async (_, change) => {
      await change();
      input().focus();
      await esc();
      assert.ok(!focused());
      assert.deepEqual(posts('interrupt'), []);
    });

    it('still, once a reply begun since is dropped: out of the composer, the reply, then back in it', async () => {
      await fire(() => setQuote(key, '> Replying to your message: The PR is ready'));
      await esc();
      await fire(() => document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
      assert.equal(getQuote(key), '');
      assert.deepEqual(posts('interrupt'), []);
      input().focus();
      await esc();
      assert.deepEqual(posts('interrupt'), [{ unanswered: true }]);
    });

    it.each([{ isComposing: true }, { keyCode: 229 }])('never the Escape of an IME conversion (%o)', async (ime) => {
      await esc(ime);
      assert.deepEqual(posts('interrupt'), []);
      assert.ok(focused());
    });
  });

  it("a waiting post's Take back takes back that one, and says so when the Desk has just read it", async () => {
    await desk(
      withPilot((p) => {
        working(p);
        p.headless!.outbox = [{ id: 'm1', text: 'merge it', images: 0, at: 0, state: 'queued' }];
      }),
    );
    await fire(() => $('[data-action="take-back"]').click());
    assert.deepEqual(posts('interrupt'), [{ message: 'm1' }]);
    await answer('POST /api/orchestrators/pilot/interrupt', { ok: true });
    assert.deepEqual(
      getToasts().map((t) => t.title),
      ['Not taken back'],
    );
  });

  it('compacts from its ⋮ between turns, with a focus if given; a refusal stays in the dialog', async () => {
    let cleared = 0,
      reloaded = 0;
    await desk(withPilot(idle), {
      clear: () => {
        cleared++;
      },
      stop: () => {},
      reload: () => {
        reloaded++;
      },
    });
    const menu = () => fire(() => $('#btn-desk-menu').click());
    const item = (id: string) => document.querySelector<HTMLButtonElement>(`#hm-${id}`)!;
    await menu();
    // its conversation alone (its settings are in Settings; a phone's topics and pages are its topbar's
    // Topics); the recorded one runs on rules from before a save: Reload rules
    assert.equal(document.querySelector('.mantine-Menu-label')!.textContent, 'Conversation');
    assert.deepEqual(
      [...document.querySelectorAll('[id^=hm-]')].map((e) => e.textContent),
      ['Compact…', 'Reload rulesrules changed', 'Clear (fresh session)…', 'Stop…'],
    );
    await fire(() => item('reload').click());
    assert.equal(reloaded, 1);
    await menu();
    await fire(() => item('clear').click());
    assert.equal(cleared, 1);
    await menu();
    await fire(() => item('compact').click());
    const focus = document.querySelector<HTMLInputElement>('#cp-focus')!;
    await fire(() => {
      focus.value = '  the open PRs  ';
    });
    await fire(() => document.querySelector<HTMLElement>('#cp-ok')!.click());
    assert.deepEqual(posts('compact'), [{ focus: 'the open PRs' }]);
    await answer(
      'POST /api/orchestrators/pilot/compact',
      { error: { code: 'busy', message: 'it is working: compact once its turn has ended' } },
      409,
    );
    assert.equal(document.querySelector('#cp-error')!.textContent, 'it is working: compact once its turn has ended');
    await fire(() => document.querySelector<HTMLElement>('#cp-ok')!.click());
    await answer('POST /api/orchestrators/pilot/compact', { ok: true });
    assert.ok(document.querySelector('#cp-focus') === null, 'closed once sent');
    for (const status of ['working', 'blocked'] as const) {
      await desk(
        withPilot((p) => {
          idle(p);
          p.headless!.status = status;
        }),
        ACTIONS,
      );
      await menu();
      assert.ok(item('compact').disabled && item('compact').textContent === 'Compact…after this turn', status);
      assert.ok(item('reload').disabled && item('reload').textContent === 'Reload rulesafter this turn', status);
      await fire(() => item('compact').click());
      assert.ok(document.querySelector('#cp-focus') === null, `no dialog while ${status}`);
    }
    // no actions (a stopped Desk's bar): no ⋮ at all, so no Compact hint either
    await desk(
      withPilot((p) => {
        idle(p);
        p.headless!.usage!.contextPct = 90;
      }),
    );
    assert.ok(
      container.querySelector('#btn-desk-menu') === null &&
        container.querySelector('#desk-status [data-hint]') === null,
    );
  });

  it('suggests a Compact once the context is 70% full (a dot on ⋮, the context on its item), and never runs one', async () => {
    const hint = () => container.querySelector<HTMLElement>('#desk-status [data-hint]');
    await desk(withPilot(idle), ACTIONS);
    assert.ok(hint() === null);
    assert.equal($('#desk-usage .high'), null);
    assert.equal($('#btn-desk-menu').getAttribute('aria-label'), 'Orchestrator actions');
    await desk(
      withPilot((p) => {
        idle(p);
        p.headless!.usage!.contextPct = 71.4;
      }),
      ACTIONS,
    );
    assert.ok(hint() !== null && hint()!.contains($('#btn-desk-menu')));
    assert.equal($('#btn-desk-menu').getAttribute('aria-label'), 'Orchestrator actions (ctx 71%: Compact suggested)');
    assert.equal($('#desk-usage .high').textContent, ' · ctx 71%');
    await fire(() => $('#btn-desk-menu').click());
    assert.equal(document.querySelector('#hm-compact')!.textContent, 'Compact…ctx 71%');
    assert.deepEqual(posts('compact'), []);
  });

  it('says it compacts to a screen reader; where one cut, or failed, is a divider in its chat, with what its State says', async () => {
    const dividers = () =>
      [...container.querySelectorAll<HTMLElement>('#chat-log .chat-compaction')].map(
        (d) => `${d.dataset.compaction}: ${d.textContent}`,
      );
    const onState = (s: AppState): void => {
      setAppState(s);
      paneViewOnState();
    }; // app/routing.tsx's, on each State
    // `figures`: its State's compactions, once Claude Code has said the context one left (b0: an old one, its context after unknown)
    const compact = (
      c: Partial<NonNullable<OrchestratorView['headless']>['compact']>,
      status: 'idle' | 'working' = 'idle',
      figures = false,
    ) =>
      withPilot((p) => {
        idle(p);
        p.headless!.status = status;
        p.headless!.compact = { state: 'done', from: null, to: null, error: '', ...c };
        p.headless!.compactions = figures
          ? [
              { id: 'b0', from: 80, to: null, auto: false },
              { id: 'b2', from: 64.2, to: 12.5, auto: false },
            ]
          : [];
      });
    await desk(compact({ state: 'running', from: 64 }, 'working'));
    assert.equal($('#pane-view ~ [role="status"]').textContent, 'The orchestrator is compacting its conversation.');
    const line = (text: string, id?: string) => ({ ...user(text), ...(id && { id }) });
    await chat([
      line('[yoicks] compaction failed: Not enough messages to compact.', 'b1'),
      line('hello'),
      line('[yoicks] compacted automatically', 'b0'),
      line('[yoicks] compacted', 'b2'),
      line('[yoicks] compacted the list, as asked'),
    ]);
    assert.deepEqual(dividers(), [
      'failed: Compaction failed: Not enough messages to compact.',
      'done: Compacted automatically',
      'done: Compacted',
    ]);
    await fire(() => onState(compact({ from: 64, to: 12.5 }, 'idle', true)));
    assert.deepEqual(dividers(), [
      'failed: Compaction failed: Not enough messages to compact.',
      'done: Compacted automatically',
      'done: Compacted · context 64% → 13%',
    ]);
    assert.ok(container.querySelector('#desk-activity') === null, 'nothing over the composer');
    await fire(() => onState(compact({ from: 64, to: 12.5 }, 'working', true))); // the next turn: its own
    assert.equal(dividers().length, 3);
    // one the bridge made itself (past the Desk's auto_compact): its line says manual, its figures automatic
    await fire(() =>
      onState(
        withPilot((p) => {
          idle(p);
          p.headless!.compactions = [{ id: 'b2', from: 64.2, to: 12.5, auto: true }];
        }),
      ),
    );
    assert.equal(dividers()[2], 'done: Compacted automatically · context 64% → 13%');
  });

  it('shows its model and switches it, but not mid-turn; none without a list', async () => {
    await desk(withPilot()); // blocked: its turn runs
    assert.deepEqual(
      [...select().options].map((o) => `${o.value}:${o.text}`),
      ['opus:Opus 5.5', 'sonnet:Sonnet 5.5'],
    );
    assert.equal(select().value, 'sonnet');
    assert.equal(select().disabled, true);
    await desk(withPilot(idle));
    assert.equal(select().disabled, false);
    await change('opus');
    assert.deepEqual(posts('model'), [{ model: 'opus' }]);
    await answer(
      'POST /api/orchestrators/pilot/model',
      { error: { code: 'busy', message: 'it is working: change the model once its turn has ended' } },
      409,
    );
    assert.deepEqual(
      getToasts().map((t) => `${t.title}: ${t.body}`),
      ['Model not changed: it is working: change the model once its turn has ended'],
    );
    await change('opus');
    await answer(
      'POST /api/orchestrators/pilot/model',
      { error: { code: 'model_pending', message: "Claude Code hasn't answered within 10s" } },
      504,
    );
    assert.equal(getToasts().at(-1)!.title, 'Model change pending');
    await desk(
      withPilot((p) => {
        idle(p);
        p.headless!.model = p.headless!.activeModel = 'claude-gone-1';
      }),
    ); // saved, no longer listed
    assert.deepEqual(
      [...select().options].map((o) => o.value),
      ['claude-gone-1', 'opus', 'sonnet'],
    );
    assert.equal(select().value, 'claude-gone-1');
    await desk(
      withPilot((p) => {
        idle(p);
        p.headless!.models = [];
      }),
    );
    assert.ok(container.querySelector('#desk-model') === null);
  });

  it('shows the model in effect: with none chosen, a session resumed on Fable shows Fable; not said yet, the choice or …', async () => {
    await desk(
      withPilot((p) => {
        idle(p);
        p.headless!.model = '';
        p.headless!.activeModel = 'claude-fable-5-2';
        p.headless!.models.push(
          {
            value: 'claude-fable-5-2[1m]',
            displayName: 'Fable',
            description: 'Fable 5.2 · Most capable',
            resolvedModel: 'claude-fable-5-2',
          },
          {
            value: 'fable',
            displayName: 'Fable 5.2',
            description: 'For your toughest challenges',
            resolvedModel: 'claude-fable-5-2',
          },
        );
      }),
    );
    assert.equal(`${select().value}:${select().selectedOptions[0].text}`, 'claude-fable-5-2[1m]:Fable');
    await change('opus');
    assert.deepEqual(posts('model'), [{ model: 'opus' }]);
    await desk(
      withPilot((p) => {
        idle(p);
        p.headless!.activeModel = '';
      }),
    );
    assert.equal(select().value, 'sonnet');
    await desk(
      withPilot((p) => {
        idle(p);
        p.headless!.model = p.headless!.activeModel = '';
      }),
    );
    assert.equal(
      `${select().value}:${select().selectedOptions[0].text}:${select().selectedOptions[0].disabled}`,
      ':…:true',
    );
  });

  it('takes a typed /clear, /reset or /new for its Clear, asked first, which Claude Code would run on its own unasked', async () => {
    let cleared = 0;
    await desk(withPilot(idle), { ...ACTIONS, clear: () => void cleared++ });
    const field = $<HTMLTextAreaElement>('#pane-input');
    const left: string[] = [];
    for (const text of ['/clear', '/reset ', '/new', '/clear the old plan']) {
      await type(field, text);
      await fire(() => $('#btn-send-enter').click());
      left.push(field.value);
    }
    assert.deepEqual([cleared, left], [4, ['', '', '', '/clear the old plan']], 'words after it stay, for a Cancel');
    assert.deepEqual(posts('send'), []);
    for (const text of ['/clearly not', 'run /clear there', ' /clear']) {
      await type(field, text);
      await fire(() => $('#btn-send-enter').click());
      await answer('POST /api/orchestrators/pilot/send', { ok: true });
    }
    assert.deepEqual([cleared, posts('send').length], [4, 3], 'an ordinary message');
    // a reply and a repository picked go before the words of a message, not before these
    setQuote(key, '> Replying to your message: PR #1');
    setRepo(key, '/r/app');
    await desk(withPilot(idle), { ...ACTIONS, clear: () => void cleared++ });
    await type($<HTMLTextAreaElement>('#pane-input'), '/clear');
    await fire(() => $('#btn-send-enter').click());
    assert.deepEqual([cleared, posts('send').length], [5, 3]);
    // a question's Chat about this sends as directly
    await desk(withPilot(), { ...ACTIONS, clear: () => void cleared++ });
    await chatAbout('/clear');
    await fire(() => $('#headless-prompt-chat-send').click());
    assert.deepEqual([cleared, chatField().value, posts('send').length], [6, '', 3]);
    await type(chatField(), '/clear the old plan');
    await fire(() => $('#headless-prompt-chat-send').click());
    assert.deepEqual([cleared, chatField().value, posts('send').length], [7, '/clear the old plan', 3]);
  });

  it("offers Compact and Clear, each through its confirmation, under a reply the model's safeguards stopped", async () => {
    let cleared = 0;
    const actions = { ...ACTIONS, clear: () => void cleared++ };
    const reply = { kind: 'assistant', text: 'API Error: flagged', sidechain: false, ts: null };
    const box = () => container.querySelector<HTMLElement>('#chat-log [data-stopped]');
    const button = (name: string) => box()!.querySelector<HTMLButtonElement>(`[data-action="stopped-${name}"]`)!;
    await desk(withPilot(idle), actions);
    await chat([user('hello'), reply]);
    assert.ok(box() === null, 'none under another API error');
    await desk(withPilot(idle), actions);
    await chat([user('hello'), { ...reply, refused: true }]);
    assert.match(box()!.textContent, /safeguards stopped this reply.*Compact.*Clear/);
    await fire(() => button('compact').click());
    assert.ok(document.querySelector('#cp-ok'), "Compact's own dialog");
    await fire(() => button('clear').click());
    assert.deepEqual([cleared, posts('compact'), posts('clear'), posts('send')], [1, [], [], []]);
    await fire(() => document.querySelector<HTMLElement>('#cp-cancel')!.click());
    for (const s of [withPilot(working), withPilot()]) {
      // at work, and at its open question
      await desk(s, actions);
      await chat([user('hello'), { ...reply, refused: true }, user('and now?')]);
      assert.deepEqual([button('compact').disabled, button('clear').disabled], [true, false]);
    }
  });

  it('shows its usage (old limits dimmed, the missing left out) and its warnings with what they offer', async () => {
    let cleared = 0;
    await desk(
      withPilot((p) => {
        p.headless!.warnings.push({
          kind: 'version',
          message:
            'Claude Code 9.9.9 is newer than the supported versions (2.1.331–2.1.341): not in the list yet; it keeps running',
          since: Date.now(),
          actions: [],
        });
      }),
      {
        ...ACTIONS,
        clear: () => {
          cleared++;
        },
      },
    );
    assert.deepEqual(
      [...container.querySelectorAll('#desk-usage span')].map(
        (e) => `${e.textContent}|${e.classList.contains('stale') ? 'stale' : ''}`,
      ),
      ['5h 35%|stale', ' · fable 47%|stale', ' · ctx 13%|'],
    );
    const rows = [...container.querySelectorAll<HTMLElement>('.desk-warning')];
    assert.deepEqual(
      rows.map(
        (r) =>
          `${r.dataset.kind}:${[...r.querySelectorAll<HTMLElement>('button')].map((b) => b.dataset.action).join(',')}`,
      ),
      ['silent:interrupt,clear', 'unknown_event:', 'version:'],
    );
    await fire(() => rows[0].querySelector<HTMLElement>('[data-action=clear]')!.click());
    assert.equal(cleared, 1);
  });

  it("opens when each limit resets from its usage, a button, and counts down at each minute's start with no State push", async () => {
    const T = new Date(2026, 0, 15, 9, 0).getTime(); // local time, as the clock times are; the limits read at T, the page opened 30 s on
    vi.useFakeTimers({ now: T + 30_000, toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    try {
      setAppState(
        withPilot((p) => {
          idle(p);
          p.headless!.usage = {
            fiveHour: { utilization: 0.42, resetsAt: T + (2 * 60 + 13) * 60_000 },
            sevenDay: { utilization: 0.34, resetsAt: T + (3 * 24 + 4) * 3_600_000 },
            scoped: null,
            contextPct: 23,
            at: T,
          };
        }),
      );
      location.hash = '#/desk/pilot';
      store.view.activePaneId = 'hl:pilot';
      store.view.deskMode = true;
      ({ container, unmount } = await render(<Pane paneId="hl:pilot" desk={true} name="pilot" />));
      await settle(0);
      const btn = $('[data-action=usage]');
      const rows = () =>
        [...container.querySelectorAll('[data-usage-resets] [data-limit]')].map((r) =>
          [...r.children].map((c) => c.textContent).join(' '),
        );
      assert.equal(btn.tagName, 'BUTTON'); // a keyboard's Tab reaches it, Enter or Space opens it
      assert.equal($('#desk-usage').textContent, '5h 42% · 7d 34% · ctx 23%'); // the figures as they were: no time in them
      assert.deepEqual([btn.getAttribute('aria-expanded'), rows()], ['false', []]);

      await fire(() => {
        btn.focus();
        btn.click();
      }); // as a keyboard does: Tab to it, then Enter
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
      await fire(() =>
        $('[data-usage-resets]').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })),
      );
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
    await desk(
      withPilot((p) => {
        idle(p);
        p.headless!.usage = { fiveHour: null, sevenDay: null, scoped: null, contextPct: 23, at: 0 };
      }),
    );
    assert.equal($('#desk-usage').textContent, 'ctx 23%');
    assert.equal(container.querySelector('[data-action=usage]'), null);
  });
});

describe('replying on a Desk, and asking about a to-do item', () => {
  const said = {
    kind: 'assistant' as const,
    text: 'The **PR** is ready:\nhttps://github.com/o/r/pull/7',
    sidechain: false,
    ts: null,
  };
  const mine = user('deploy it');
  // a PC's right click (Mantine's Menu.ContextMenu); its menu in #modal-root (the chat's own root)
  const menu = (el: Element): Promise<void> =>
    fire(() => {
      el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 5, clientY: 5 }));
    });
  const choose = (action: string): Promise<void> =>
    fire(() => document.querySelector<HTMLElement>(`#modal-root [data-action="${action}"]`)!.click());
  const items = () =>
    [...document.querySelectorAll<HTMLElement>('#modal-root [data-action]')].map((e) => e.dataset.action);
  const todo = { ...item('t1', 'merge PR #7'), agent: 'w-review', url: 'https://github.com/o/r/pull/7' };
  const todoMenu = async (): Promise<void> => {
    await fire(() => $('[data-action="needs"]').click());
    await fire(() => $('[data-todo="t1"]').click());
  };
  beforeEach(() => {
    document.body.insertAdjacentHTML('beforeend', '<div id="modal-root"></div>');
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: q === DESKTOP_QUERY })); // a PC, but where a test says a phone
  });
  afterEach(() => {
    document.querySelector('#modal-root')?.remove();
  });

  it("on a phone a long press is the OS's (its text selection), and a tap opens the menu; not on a link, nor a tap ending a selection", async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: false }));
    await deskChat([said]);
    const msg = $('#chat-log .chat-assistant');
    assert.equal(msg.getAttribute('style'), null, 'no user-select: none, no -webkit-touch-callout: none');
    const ev = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
    await fire(() => {
      msg.dispatchEvent(ev);
    }); // Android's long press
    assert.deepEqual([ev.defaultPrevented, items()], [false, []], "the OS's: selecting words, its own Copy");
    // `select`: a selection made between its touchstart and its click (a long press's); else a tap drops any
    const tap = (el: Element, { held = 0, select = false } = {}): Promise<void> =>
      fire(() => {
        const down = new TouchEvent('touchstart', { bubbles: true });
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
    link.addEventListener('click', (e) => {
      e.preventDefault();
    }); // no navigation in happy-dom (it would fetch the URL)
    await tap(link);
    assert.deepEqual(items(), [], 'a link opens itself');
    getSelection()!.selectAllChildren(msg.querySelector('.chat-md')!);
    await tap(msg);
    assert.deepEqual(items(), [], 'only ends the selection');
    await tap(msg);
    assert.deepEqual(items(), ['reply', 'todo', 'copy', 'raw']);
    const at = document.querySelector<HTMLElement>('#modal-root [role="menu"]')!.style;
    assert.deepEqual(
      [at.left, Math.abs(parseFloat(at.top) - 30)],
      ['20px', 8],
      'where it was tapped (its offset from the point)',
    );
    // a tap with it open only closes it (its click-outside, a touchstart on the document)
    await tap(msg);
    await act(
      () =>
        new Promise<void>((r) => {
          setTimeout(r, 300);
        }),
    ); // past its closing transition
    assert.deepEqual(items(), [], 'closed, not opened again');
    await tap(msg);
    await choose('reply');
    assert.equal(getQuote(key), '> Replying to your message: The PR is ready: https://github.com/o/r/pull/7');
  });

  it('on a phone a tap on a code block shows its Copy (no menu of the message), which copies it; a touch elsewhere hides it', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: false }));
    const copied: string[] = [];
    vi.stubGlobal('navigator', {
      ...navigator,
      clipboard: {
        writeText: async (t: string) => {
          copied.push(t);
        },
      },
    });
    await deskChat([{ ...said, text: 'Run it:\n\n```sh\ngh pr merge 7\n```' }]);
    const tap = (el: Element): Promise<void> =>
      fire(() => {
        el.dispatchEvent(new Event('pointerdown', { bubbles: true }));
        el.dispatchEvent(new TouchEvent('touchstart', { bubbles: true }));
        el.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      });
    const copy = $('#chat-log .chat-assistant .chat-code-copy');
    assert.equal(copy.dataset.shown, undefined, 'hidden until then');
    await tap($('#chat-log .chat-assistant .chat-code code'));
    assert.deepEqual([copy.dataset.shown, items()], ['true', []], 'shown, and no menu over it');
    await tap(copy);
    assert.deepEqual([copied, items(), copy.getAttribute('aria-label')], [['gh pr merge 7'], [], 'Copied']);
    await tap($('#chat-log .chat-assistant .chat-p'));
    assert.deepEqual(
      [copy.dataset.shown, items()],
      [undefined, ['reply', 'todo', 'copy', 'raw']],
      "hidden; the message's own words open its menu",
    );
  });

  it("on a phone a tap on a long post's Show more opens it, no menu of the message", async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: false }));
    await deskChat([
      { ...said, text: `<!-- topic site: the plan -->\n${['Tapped.', '2', '3', '4', '5', '6', '7'].join('\n\n')}` },
    ]);
    const fold = $('#chat-log .chat-assistant [data-fold] > summary');
    await fire(() => {
      fold.dispatchEvent(new TouchEvent('touchstart', { bubbles: true }));
      fold.click();
    });
    assert.deepEqual([fold.textContent, items()], ['Show less', []]);
  });

  it('on a PC a click on a code block leaves its Copy to the hover, as ↩', async () => {
    await deskChat([{ ...said, text: 'Run it:\n\n```sh\ngh pr merge 7\n```' }]);
    await fire(() => $('#chat-log .chat-assistant .chat-code code').click());
    assert.equal($('#chat-log .chat-assistant .chat-code-copy').dataset.shown, undefined);
  });

  it('Reply on a message quotes it above the composer, focused, and sends the quote first; the ↩ beside one too; ✕ drops it', async () => {
    await deskChat([said, mine]);
    await menu($('#chat-log .chat-assistant'));
    await choose('reply');
    assert.equal($('#composer-quote').dataset.quoteOf, 'you');
    assert.equal(
      $('#composer-quote').textContent,
      'Replying to the orchestratorThe PR is ready: https://github.com/o/r/pull/7',
    );
    assert.ok(document.activeElement === input(), 'focused, to type at once');
    await type(input(), 'merge it');
    await fire(() => $('#btn-send-enter').click());
    assert.deepEqual(posts('send'), [
      { text: '> Replying to your message: The PR is ready: https://github.com/o/r/pull/7\n\nmerge it' },
    ]);
    await answer('POST /api/orchestrators/pilot/send', { ok: true });
    assert.ok(container.querySelector('#composer-quote') === null && getQuote(key) === '', 'sent: gone');
    await fire(() => $('#chat-log .chat-user [aria-label="Reply"]').click()); // the user's own, from its ↩
    assert.equal($('#composer-quote').dataset.quoteOf, 'me');
    assert.equal(getQuote(key), '> Replying to my message: deploy it');
    await fire(() => $('#composer-quote [aria-label="Cancel the reply"]').click());
    assert.ok(container.querySelector('#composer-quote') === null && getQuote(key) === '', 'dropped');
  });

  const past = (ms: number): Promise<void> =>
    act(
      () =>
        new Promise<void>((r) => {
          setTimeout(r, ms);
        }),
    );

  it('its menu (its ⋮ on a PC too) shows its Markdown as written, to select and copy, then formatted again', async () => {
    await deskChat([said, mine]);
    const msg = $('#chat-log .chat-assistant');
    const more = msg.querySelector<HTMLElement>('[aria-label="Message actions"]')!;
    // as a keyboard would: the ⋮ focused, its menu, an item: its focus back on the ⋮, not lost with the menu
    more.focus();
    await fire(() => more.click());
    assert.deepEqual(items(), ['reply', 'todo', 'copy', 'raw']);
    assert.equal(document.querySelector('#modal-root [data-action="raw"]')!.textContent, 'Show raw text');
    document.querySelector<HTMLElement>('#modal-root [data-action="raw"]')!.focus();
    await choose('raw');
    assert.ok(document.activeElement === more, 'focus back on the ⋮');
    assert.ok(msg.querySelector('.chat-md') === null, 'its prose gone');
    assert.equal(msg.querySelector('.chat-raw')!.textContent, said.text);
    assert.ok(container.querySelector('#chat-log .chat-user .chat-md') !== null, "another message's as it was");
    await past(300); // its closing transition
    more.blur();
    await menu(msg);
    assert.equal(document.querySelector('#modal-root [data-action="raw"]')!.textContent, 'Show formatted');
    document.querySelector<HTMLElement>('#modal-root [data-action="raw"]')!.focus();
    await choose('raw');
    assert.ok(msg.querySelector('.chat-raw') === null);
    assert.ok(document.activeElement !== more, "a right click's menu: not to the ⋮, which would show it");
    assert.equal(msg.querySelector('.chat-md strong')!.textContent, 'PR');
  });

  it('a [yoicks] notice has no Reply: no ↩, its menu Copy only', async () => {
    await deskChat([user('[yoicks] w-a: working → done'), said]);
    const notice = $('#chat-log .chat-notice');
    assert.ok(notice.querySelector('.chat-reply') === null, 'no ↩');
    assert.ok(
      container.querySelector('#chat-log .chat-assistant .chat-reply') !== null,
      "the Desk's own message keeps its ↩",
    );
    await menu(notice);
    assert.deepEqual(items(), ['copy']);
  });

  it('drops a sent quote also where storage keeps nothing (full, or a private window)', async () => {
    await deskChat([said]);
    noStorage();
    await fire(() => $('#chat-log .chat-assistant [aria-label="Reply"]').click());
    assert.equal($('#composer-quote').dataset.quoteOf, 'you');
    await type(input(), 'merge it');
    await fire(() => $('#btn-send-enter').click());
    await answer('POST /api/orchestrators/pilot/send', { ok: true });
    assert.ok(container.querySelector('#composer-quote') === null, 'not sent again with the next message');
  });

  it("Copy copies its words; on a link (or with its text selected) the menu is the browser's", async () => {
    const copied: string[] = [];
    vi.stubGlobal('navigator', {
      ...navigator,
      clipboard: {
        writeText: async (t: string) => {
          copied.push(t);
        },
      },
    });
    await deskChat([said]);
    await menu($('#chat-log .chat-assistant'));
    await choose('copy');
    await flush();
    assert.deepEqual(copied, [said.text]);
    assert.deepEqual(
      getToasts().map((t) => t.title),
      ['Copied'],
    );
    const link = $('#chat-log .chat-assistant a');
    await fire(() => {
      link.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 2 }));
    });
    const ev = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
    await fire(() => {
      link.dispatchEvent(ev);
    });
    assert.equal(ev.defaultPrevented, false, "the browser's menu: open, copy the link");
    assert.equal($('#chat-log .chat-assistant').hasAttribute('data-expanded'), false, 'no menu of ours');
  });

  it("Copy copies a post's Markdown as written: its tag, comment lines and suggestions out, its code blocks whole", async () => {
    const copied: string[] = [];
    vi.stubGlobal('navigator', {
      ...navigator,
      clipboard: {
        writeText: async (t: string) => {
          copied.push(t);
        },
      },
    });
    const code = '````md\n```sh\nmake test\n```\n<!-- a comment in the code: kept -->\n````';
    const list = '## Plan\n\n- **build** it with `make`\n  - then read [the docs](https://example.com/docs)\n1. ship';
    await deskChat([
      {
        ...said,
        text: `<!-- topic site (w-a): the plan -->\n\n${list}\n<!-- topic site: a stray tag -->\n${code}\n\n---\n\nNext.\n\n<!-- suggest\n- go\n-->`,
      },
    ]);
    const [first, second] = [...container.querySelectorAll<HTMLElement>('#chat-log .chat-assistant')];
    await menu(first);
    await choose('copy');
    await act(
      () =>
        new Promise<void>((r) => {
          setTimeout(r, 300);
        }),
    ); // past its menu's closing transition
    await menu(second);
    await choose('copy');
    await flush();
    assert.deepEqual(copied, [`${list}\n\n${code}`, 'Next.'], "the stray tag's line a blank one, as the chat reads it");
  });

  it('Copy and Show raw text take a folded post whole', async () => {
    const copied: string[] = [];
    vi.stubGlobal('navigator', {
      ...navigator,
      clipboard: {
        writeText: async (t: string) => {
          copied.push(t);
        },
      },
    });
    const body = ['One.', 'Two.', 'Three.', 'Four.', 'Five.', 'Six.', 'Seven.'].join('\n\n');
    await deskChat([{ ...said, text: `<!-- topic site: the plan -->\n${body}` }]);
    const msg = $('#chat-log .chat-assistant');
    assert.ok(msg.querySelector('[data-fold]') !== null, 'folded');
    await menu(msg);
    await choose('copy');
    await past(300); // its menu's closing transition
    await menu(msg);
    await choose('raw');
    await flush();
    assert.deepEqual(copied, [body]);
    assert.equal(msg.querySelector('.chat-raw')!.textContent, body);
    assert.ok(msg.querySelector('[data-fold]') === null, 'no fold over its raw text');
  });

  it("Copy on the user's message copies it as sent, its quote and repository lines too, never the topic it was sent reading; Reply quotes its words; one of such lines alone has Copy only", async () => {
    const copied: string[] = [];
    vi.stubGlobal('navigator', {
      ...navigator,
      clipboard: {
        writeText: async (t: string) => {
          copied.push(t);
        },
      },
    });
    const sent =
      '> Replying to your message: The PR is ready\n\n> Reading: site — the plan\n\n> Repository: /home/u/site\n\nmerge **it**:\n\n```sh\ngh pr merge 7\n```';
    await deskChat([user(sent), user('> Add to to-do: The PR is ready')]);
    const [mineSent, added] = [...container.querySelectorAll<HTMLElement>('#chat-log .chat-user')];
    await menu(mineSent);
    await choose('copy');
    await act(
      () =>
        new Promise<void>((r) => {
          setTimeout(r, 300);
        }),
    ); // past its menu's closing transition
    assert.equal(mineSent.dataset.quote, '> Replying to my message: merge it: gh pr merge 7');
    assert.ok(added.querySelector('.chat-reply') === null, 'no words to reply to: no ↩');
    await menu(added);
    assert.deepEqual(items(), ['copy']);
    await choose('copy');
    await flush();
    assert.deepEqual(copied, [sent.replace('> Reading: site — the plan\n\n', ''), '> Add to to-do: The PR is ready']);
  });

  it('takes a tap on what a reply quotes to that message, marking it, or says it is not shown; a reply to it quotes its words', async () => {
    const scrolled: Element[] = [];
    vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(function (this: Element) {
      scrolled.push(this);
    });
    await deskChat([
      said,
      mine,
      user(`${quoteLine('you', said.text)}\n\nmerge it`),
      user('> Replying to your message: long gone\n\nand?'),
    ]);
    const [, reply, lost] = [...container.querySelectorAll<HTMLElement>('#chat-log .chat-user')];
    assert.equal(
      reply.dataset.quote,
      '> Replying to my message: merge it',
      'a reply to it quotes its words, not its quote',
    );
    await fire(() => reply.querySelector<HTMLElement>('.chat-quote-ref')!.click());
    const original = $('#chat-log .chat-assistant');
    assert.ok(scrolled.length === 1 && scrolled[0] === original, 'scrolled to the original');
    assert.equal(original.dataset.flash, '');
    await fire(() => lost.querySelector<HTMLElement>('.chat-quote-ref')!.click());
    assert.equal(scrolled.length, 1);
    assert.deepEqual(
      getToasts().map((t) => t.title),
      ['Not in this chat'],
    );
    vi.restoreAllMocks();
  });

  it("Add to to-do on an orchestrator's message sends its line at once, the composer as it is; the user's own has none, and the item it is added as plays no sound", async () => {
    const audio = fakeAudio();
    dispatchEvent(new Event('pointerup')); // a tap: audio may start
    setDraft(key, 'my draft');
    await deskChat([said, mine]);
    await menu($('#chat-log .chat-user'));
    assert.deepEqual(items(), ['reply', 'copy', 'raw'], "the user's own message: no Add to to-do");
    await menu($('#chat-log .chat-assistant'));
    await choose('todo');
    assert.deepEqual(posts('send'), [{ text: '> Add to to-do: The PR is ready: https://github.com/o/r/pull/7' }]);
    await answer('POST /api/orchestrators/pilot/send', { ok: true });
    assert.deepEqual(
      getToasts().map((t) => t.title),
      ['Sent'],
    );
    assert.deepEqual([input().value, getQuote(key)], ['my draft', ''], 'the draft stays; no quote in the composer');
    playNews({ todos: ['pilot'] });
    assert.deepEqual(audio.tones, [], 'the item it asked for: no sound');
    playNews({ todos: ['pilot'] });
    assert.ok(audio.tones.length > 0, 'one more: the sound');
  });

  it('■ gives an Add to to-do back to the composer, where Send sends its line alone', async () => {
    await desk(withPilot(working));
    const line = quoteLine('add', said.text);
    await interrupt({ text: line });
    assert.deepEqual([getQuote(key), input().value, $('#composer-quote').dataset.quoteOf], [line, '', 'add']);
    await fire(() => $('#btn-send-enter').click());
    assert.deepEqual(posts('send'), [{ text: line }]);
  });

  it('an Add to to-do shows the message on top of its bubble, a tap scrolls to it; refused while its question is open', async () => {
    const scrolled: Element[] = [];
    vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(function (this: Element) {
      scrolled.push(this);
    });
    await deskChat([said, user(quoteLine('add', said.text))], withPilot()); // blocked on its question
    const added = $('#chat-log .chat-user');
    assert.equal(
      added.querySelector('.chat-quote-ref')!.textContent,
      'Add to to-doThe PR is ready: https://github.com/o/r/pull/7',
    );
    await fire(() => added.querySelector<HTMLElement>('.chat-quote-ref')!.click());
    assert.ok(scrolled.length === 1 && scrolled[0] === $('#chat-log .chat-assistant'), 'scrolled to the original');
    vi.restoreAllMocks();
    await menu($('#chat-log .chat-assistant'));
    await choose('todo');
    assert.deepEqual(posts('send'), [], 'not sent');
    assert.deepEqual(
      getToasts().map((t) => t.title),
      ['Answer the question first'],
    );
  });

  it('keeps the quote with the draft (stored: a reload too); while its question is open: shown with the locked draft, not sent with what is written about the question, no new one', async () => {
    setDraft(key, 'my draft');
    setQuote(key, quoteLine('you', 'earlier words'));
    await deskChat([said], withPilot()); // blocked on its question
    const kept = (): unknown[] => [$('#composer-quote').dataset.quoteOf, input().value, getQuote(key)];
    assert.deepEqual(
      [...kept(), input().disabled],
      ['you', 'my draft', '> Replying to your message: earlier words', true],
    );
    await fire(() => $('#headless-prompt-chat').click());
    await menu($('#chat-log .chat-assistant'));
    await choose('reply');
    assert.deepEqual(
      getToasts().map((t) => t.title),
      ['Answer the question first'],
    );
    await type(chatField(), 'why?');
    await fire(() => $('#headless-prompt-chat-send').click());
    assert.deepEqual(posts('send'), [{ text: 'why?', question: '1a2b3c4d' }]);
    await answer('POST /api/orchestrators/pilot/send', { ok: true });
    await fire(() => setAppState(withPilot(idle)));
    assert.deepEqual(kept(), ['you', 'my draft', '> Replying to your message: earlier words'], 'as they were');
  });

  it('a Reply or an Ask is set beside what is typed, never in its place', async () => {
    await deskChat(
      [said],
      withPilot((p) => {
        idle(p);
        p.todos = [todo];
      }),
    );
    await type(input(), 'half a thought');
    await fire(() => $('#chat-log .chat-assistant [aria-label="Reply"]').click());
    assert.deepEqual(
      [$('#composer-quote').dataset.quoteOf, input().value, getDraft(key)],
      ['you', 'half a thought', 'half a thought'],
    );
    await todoMenu();
    await fire(() => $('[data-action="todo-ask"]').click());
    assert.deepEqual(
      [$('#composer-quote').dataset.quoteOf, input().value, getDraft(key)],
      ['todo', 'half a thought', 'half a thought'],
    );
  });

  it('Ask on a to-do item closes the drawer of Desks and quotes the item (text, id, worker, link) in the composer, focused', async () => {
    await desk(
      withPilot((p) => {
        idle(p);
        p.todos = [todo];
      }),
    );
    await todoMenu();
    await fire(() => $('[data-action="todo-ask"]').click());
    assert.ok(container.querySelector('[data-desk-drawer]') === null, 'closed');
    assert.deepEqual(
      [$('#composer-quote').dataset.quoteOf, $('#composer-quote').textContent],
      ['todo', 'Asking about a to-domerge PR #7'],
    );
    await act(
      () =>
        new Promise<void>((r) => {
          setTimeout(r, 30);
        }),
    ); // past a focus return (the drawer's, Mantine's: none after an Ask)
    assert.ok(document.activeElement === input(), 'in the composer, not back on Needs you');
    await type(input(), 'is CI green?');
    await fire(() => $('#btn-send-enter').click());
    assert.deepEqual(posts('send'), [
      { text: '> To-do: merge PR #7 (id t1, worker w-review, https://github.com/o/r/pull/7)\n\nis CI green?' },
    ]);
  });

  it('has Ask off while its question is open, and none on a stopped Desk (no composer)', async () => {
    await desk(
      withPilot((p) => {
        p.todos = [todo];
      }),
    );
    await todoMenu();
    assert.equal($<HTMLButtonElement>('[data-action="todo-ask"]').disabled, true);
    await stoppedDesk((p) => {
      p.todos = [todo];
    });
    await todoMenu();
    assert.ok(
      container.querySelector('[data-action="todo-done"]') &&
        container.querySelector('[data-action="todo-ask"]') === null,
    );
  });

  it("counts a stopped Desk's questions put off too, and says they wait for its start", async () => {
    const q = pilot().headless!.pending!;
    await stoppedDesk((p) => {
      p.todos = [];
      p.headless!.deferred = [q, { ...q, id: 'q2' }];
    });
    assert.match($('[data-action="needs"]').textContent!, /^Needs you · 2/);
    await fire(() => $('[data-action="needs"]').click());
    assert.equal($('[data-put-off]').textContent, '2 questions wait for your answer later, once it is started.');
  });

  it("a phone's bar on a stopped Desk never run (no usage, no models), with a warning: the warning alone, no row of tools", async () => {
    await stoppedDesk((p) => {
      p.headless!.usage = null;
      p.headless!.models = [];
      p.schedules = [];
      p.headless!.warnings = [
        { kind: 'canary', message: 'The Claude Code check failed', since: Date.now(), actions: [] },
      ];
    });
    assert.ok(container.querySelector('#desk-status .desk-row') === null, 'no row');
    assert.match(
      $('#desk-status').textContent!,
      /^⚠ The Claude Code check failed/,
      'the warning first: nothing (a stray 0) before it',
    );
  });
});

describe("the repository a Desk's message is about", () => {
  // its own list: one directory; its agents (p1, p3, p4) are all in /home/u/repo's workspaces (p3 in its linked worktree)
  const withRepos = (repos: string[]) => ({
    ...config,
    orchestrators: [{ ...config.orchestrators[0], name: 'pilot', repos }],
  });
  const shownItems = () =>
    [...document.querySelectorAll<HTMLElement>('[data-repo-picker] [data-repo]')].map((e) => e.dataset.repo);
  const pickRepo = (path: string): Promise<void> =>
    fire(() => document.querySelector<HTMLElement>(`[data-repo-picker] [data-repo="${path}"]`)!.click());
  const openPicker = async (repos: string[] = ['/home/u/site']): Promise<void> => {
    await fire(() => $('#btn-repo').click());
    await answer('GET /api/config', withRepos(repos));
  };
  beforeEach(() => {
    document.body.insertAdjacentHTML('beforeend', '<div id="modal-root"></div>');
  });
  afterEach(() => {
    document.querySelector('#modal-root')?.remove();
  });

  it("agentRepos: where the Desk's agents are, each once (a linked worktree's main checkout); no other Desk's", () => {
    assert.deepEqual(agentRepos(withPilot(), 'pilot'), ['/home/u/repo']);
    assert.deepEqual(
      agentRepos(
        withPilot((p) => {
          p.agents = ['p5'];
        }),
        'pilot',
      ),
      [],
      'nowhere known',
    );
    assert.deepEqual(agentRepos(withPilot(), 'nope'), []);
  });

  it("shows a path from ~ under the bridge's desk, its last part kept whole, all of it on hover; Edit… opens Settings on the Desk's Repositories", async () => {
    await desk(withPilot(idle));
    await fire(() => $('#btn-repo').click());
    await answer('GET /api/config', {
      ...withRepos(['/home/u/src/a-long-repository-name', '/srv/site']),
      home: '/home/u',
    });
    const path = (repo: string) =>
      document.querySelector<HTMLElement>(`[data-repo-picker] [data-repo="${repo}"] [data-path]`)!;
    assert.deepEqual(
      [...path('/home/u/src/a-long-repository-name').children].map((c) => c.textContent),
      ['~/src/', 'a-long-repository-name'],
      'cut before its last part',
    );
    assert.equal(path('/home/u/src/a-long-repository-name').title, '/home/u/src/a-long-repository-name');
    assert.deepEqual(
      [path('/srv/site').textContent, path('/home/u/repo').textContent],
      ['/srv/site', '~/repo'],
      "elsewhere as it is; an agent's too",
    );
    assert.ok(
      document.querySelector('[data-repo-picker] [data-repo="/srv/site"] .mantine-Menu-itemLabel.min-w-0') !== null,
      'its label may shrink: no sideways scroll',
    );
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
    assert.ok(
      document.querySelector('[data-repo-picker] [data-repo=""] [aria-label=picked]') !== null,
      'Any is the one picked',
    );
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

  it("✕ drops it; a failed read still offers Any and the agents' repositories; a locked composer offers nothing", async () => {
    await desk(withPilot(idle));
    await fire(() => $('#btn-repo').click());
    await answer('GET /api/config', { error: { code: 'error', message: 'down' } }, 500);
    assert.deepEqual(shownItems(), ['', '/home/u/repo']);
    assert.match(document.querySelector('[data-repo-picker]')!.textContent!, /Could not read its list/);
    await pickRepo('/home/u/repo');
    await fire(() => $('#composer-repo [aria-label="Let the orchestrator choose the repository"]').click());
    assert.ok(container.querySelector('#composer-repo') === null && getRepo(key) === '');
    setRepo(key, '/home/u/site');
    await desk(withPilot()); // its question open
    assert.ok($<HTMLButtonElement>('#btn-repo').disabled, 'locked');
    assert.equal($('#composer-repo').dataset.repo, '/home/u/site', 'shown with the locked draft');
  });

  it('■ gives its repository back to the picker, unless another is picked; the chat shows it over the words', async () => {
    await desk(withPilot(working));
    await interrupt({ text: '> Replying to your message: The PR is ready\n\n> Repository: /home/u/site\n\nmerge it' });
    assert.deepEqual(
      [getQuote(key), getRepo(key), input().value],
      ['> Replying to your message: The PR is ready', '/home/u/site', 'merge it'],
    );
    setRepo(key, '/home/u/repo');
    await interrupt({ text: '> Repository: /home/u/site\n\nagain' });
    assert.equal(getRepo(key), '/home/u/repo', 'the one on show stays');
    assert.equal(input().value, 'merge it\n\n> Repository: /home/u/site\n\nagain');
    await chat([user('> Replying to your message: The PR is ready\n\n> Repository: /home/u/site\n\nmerge it')]);
    const bubble = $('#chat-log .chat-user');
    assert.equal(bubble.querySelector<HTMLElement>('.chat-repo')!.textContent, 'In /home/u/site');
    assert.equal(bubble.querySelector('.chat-md')!.textContent, 'merge it');
    assert.equal(bubble.dataset.quote, '> Replying to my message: merge it', 'a Reply quotes its words');
  });
});

describe("the topic a Desk's message says was read while its chat is filtered to one", () => {
  const post = {
    kind: 'assistant' as const,
    text: '<!-- topic img (w-review): PR #1 is open -->\nIt waits for CI.',
    sidechain: false,
    ts: null,
  };
  const said = user('> Reading: img — PR #1 is open\n\n> Repository: /home/u/site\n\nand the docs?');
  const send = async (text: string): Promise<void> => {
    await type(input(), text);
    await fire(() => $('#btn-send-enter').click());
    await answer('POST /api/orchestrators/pilot/send', { ok: true });
  };
  beforeEach(async () => {
    await deskChat([post, said]);
  });
  afterEach(() => {
    setTopic('pilot', null);
  });

  it('not filtered: the message as ever', async () => {
    await send('hi');
    assert.deepEqual(posts('send'), [{ text: 'hi' }]);
  });

  it('filtered: nothing over the field, its line (with its summary) after the quote, before the repository, for each message; Show all takes it away', async () => {
    await fire(() => setTopic('pilot', 'img'));
    const outsideChat = container.cloneNode(true) as HTMLElement;
    outsideChat.querySelector('#chat-log')!.remove();
    assert.ok(!outsideChat.textContent!.includes('reading'), 'no reading hint drawn over the composer');
    await fire(() => {
      setQuote(key, quoteLine('you', 'It waits for CI.'));
      setRepo(key, '/home/u/site');
    });
    await send('and the docs?');
    await send('thanks');
    await fire(() => setTopic('pilot', null));
    await send('hi');
    await fire(() => setTopic('pilot', 'img'));
    await send('again');
    assert.deepEqual(posts('send'), [
      {
        text: '> Replying to your message: It waits for CI.\n\n> Reading: img — PR #1 is open\n\n> Repository: /home/u/site\n\nand the docs?',
      },
      { text: '> Reading: img — PR #1 is open\n\nthanks' },
      { text: 'hi' },
      { text: '> Reading: img — PR #1 is open\n\nagain' },
    ]);
  });

  it('filtered: the empty field says which topic it is about, and is as ever once all shows', async () => {
    const was = input().placeholder;
    await fire(() => setTopic('pilot', 'img'));
    assert.equal(input().placeholder, 'About # img…');
    await fire(() => setTopic('pilot', null));
    assert.equal(input().placeholder, was);
  });

  it("filtered to a topic with branches: that topic, a branch's post the latest on show or not", async () => {
    await deskChat([post, { ...post, text: '<!-- topic img-size: 2 MB at most -->\n<!-- parent img -->\nToo big.' }]);
    await fire(() => setTopic('pilot', 'img'));
    assert.ok($('#chat-log').textContent!.includes('Too big.'));
    await send('make it 4');
    assert.deepEqual(posts('send'), [{ text: '> Reading: img — PR #1 is open\n\nmake it 4' }]);
  });

  it("a topic that is no slug (a worker's tab title) is never sent; ■ gives a message back without its topic line", async () => {
    await fire(() => setTopic('pilot', 'Tab 1'));
    await send('hi');
    assert.deepEqual(posts('send'), [{ text: 'hi' }]);
    await desk(withPilot(working));
    await interrupt({ text: said.text });
    assert.deepEqual([getRepo(key), input().value], ['/home/u/site', 'and the docs?']);
  });
});

describe("what a Desk's posts suggest answering them with", () => {
  const said = (text: string) => ({ kind: 'assistant' as const, text, sidechain: false, ts: null });
  const post = (topic: string, ...s: string[]) =>
    said(`<!-- topic ${topic}: PR ${topic} is open -->\nMerge ${topic}?\n\n<!-- suggest\n${s.join('\n')}\n-->`);
  const FOUR = [post('api', 'merged'), post('ui', 'merged', 'not yet'), post('docs', 'go ahead'), post('ci', 'merged')];
  const reply = (topic: string, words: string) =>
    `> Replying to your message: Merge ${topic}?\n\n> Reading: ${topic} — PR ${topic} is open\n\n${words}`;
  // under each topic's post: its buttons, or what it was answered with
  const under = (): string[] =>
    [...container.querySelectorAll<HTMLElement>('#chat-log [data-topic-run]')].map(
      (e) =>
        `${e.dataset.topicRun}: ${e.querySelector('[data-picked]')?.textContent ?? [...e.querySelectorAll<HTMLElement>('[data-suggestion]')].map((s) => s.dataset.suggestion).join('|')}`,
    );
  const chip = (topic: string, s: string, action: 'send' | 'edit' = 'send') =>
    $<HTMLButtonElement>(`[data-topic-run=${topic}] [data-suggestion="${s}"] [data-action=suggestion-${action}]`);
  const outbox = (sent: string[], state: 'queued' | 'taken' | 'undelivered' = 'queued'): Promise<void> =>
    fire(() => {
      const s = withPilot(working);
      const entry = (text: string) => ({ id: text, text, images: 0, at: 0, state });
      s.orchestrators.at(-1)!.headless!.outbox = sent.map(entry);
      setAppState(s);
      paneViewOnState();
    });
  const OFFERED = ['api: merged', 'ui: merged|not yet', 'docs: go ahead', 'ci: merged'];

  it("each topic's under its post; taps in a row, also as it works, send each as the reply to its post, in order; ✓ then, the composer as it was", async () => {
    await deskChat(FOUR);
    assert.deepEqual(under(), OFFERED);
    await type(input(), 'a draft');
    await fire(() => setQuote(key, '> To-do: review it (id t1)'));
    const drawn = $('#chat-log .chat-assistant');
    await fire(() => chip('ui', 'not yet').click());
    assert.ok(chip('ui', 'merged').disabled, 'one answer a post');
    await outbox([reply('ui', 'not yet')]);
    await fire(() => chip('api', 'merged').click());
    const sent = [reply('ui', 'not yet'), reply('api', 'merged')];
    await outbox(sent);
    assert.deepEqual(posts('send'), [{ text: sent[0] }, { text: sent[1] }]);
    const answered = ['api: ✓ merged', 'ui: ✓ not yet', 'docs: go ahead', 'ci: merged'];
    assert.deepEqual(under(), answered);
    assert.deepEqual([input().value, getQuote(key)], ['a draft', '> To-do: review it (id t1)']);
    assert.ok(drawn.isConnected && drawn === $('#chat-log .chat-assistant'), 'the post itself the same element');

    // reloaded once both are taken in, as one turn: two bubbles, each once, no quote line in their words
    await deskChat([...FOUR, { ...user(sent.join('\n')), id: sent[1] }]);
    await outbox(sent, 'taken');
    assert.deepEqual(under().slice(0, 4), answered);
    const words = [...container.querySelectorAll('#chat-log .chat-user .chat-md')].map((e) => e.textContent);
    assert.deepEqual(words, ['not yet', 'merged']);
  });

  it('taken back, or not sent, they are offered again; none goes while its question is open', async () => {
    await deskChat(FOUR);
    await fire(() => chip('ui', 'merged').click());
    await answer('POST /api/orchestrators/pilot/send', { ok: true });
    assert.ok(chip('ui', 'merged').disabled, 'sent, before the State says so');
    await outbox([reply('ui', 'merged')]);
    await outbox([reply('ui', 'merged')], 'undelivered');
    assert.deepEqual(under(), OFFERED);
    await outbox([]);
    assert.deepEqual(under(), OFFERED);
    await fire(() => chip('ui', 'merged').click());
    await answer('POST /api/orchestrators/pilot/send', { error: { code: 'error', message: 'down' } }, 500);
    assert.ok(!chip('ui', 'merged').disabled);
    await fire(() => setAppState(withPilot())); // its question open
    await fire(() => chip('ui', 'merged').click());
    const said = getToasts().map((t) => t.title);
    assert.deepEqual([posts('send').length, ...said], [2, 'Send failed', 'Answer the question first']);
  });

  /** The clock a tap is held against what moved before it (pane-view's SETTLE_MS), stopped: the time to add to it. */
  const stopClock = (): ((ms: number) => void) => {
    let now = performance.now();
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => now);
    onTestFinished(() => clock.mockRestore());
    return (ms) => {
      now += ms;
    };
  };

  it('sends nothing at a tap right after Show all brought it there: the second of a double tap', async () => {
    const wait = stopClock();
    await deskChat(FOUR);
    await fire(() => setTopic('pilot', 'api'));
    wait(500); // the pick's own move is over
    await fire(() => $('[data-action=topic-newer]').click());
    wait(250);
    await fire(() => chip('ci', 'merged').click());
    assert.deepEqual(posts('send'), []);
    wait(250);
    await fire(() => chip('ci', 'merged').click());
    assert.deepEqual(posts('send'), [{ text: reply('ci', 'merged') }]);
  });

  it("sends a tap as a topic's older posts, read late, turn out to be none: nothing moved", async () => {
    onTestFinished(() => setTopic('pilot', null));
    const wait = stopClock();
    await deskChat(FOUR);
    await answer('/pilot/topics', { topics: [{ slug: 'api', summary: '', last: 1_000, workers: [], parent: '' }] });
    await fire(() => setTopic('pilot', 'api'));
    wait(500);
    await answer('/pilot/topics/api', { items: [] });
    await fire(() => chip('api', 'merged').click());
    assert.deepEqual(posts('send'), [{ text: reply('api', 'merged') }]);
  });

  it('the pencil puts the reply into the composer, after the draft, to change first', async () => {
    await deskChat(FOUR);
    await type(input(), 'first');
    await fire(() => chip('docs', 'go ahead', 'edit').click());
    assert.deepEqual([input().value, getQuote(key)], ['first\n\ngo ahead', '> Replying to your message: Merge docs?']);
    assert.ok(document.activeElement === input(), 'focused, to change it');
    assert.deepEqual([under(), posts('send')], [OFFERED, []]);
  });
});

describe("a PC's keys on a Desk: r, Enter, the numbers and ? (chat/post-keys.ts)", () => {
  const said = (text: string) => ({ kind: 'assistant' as const, text, sidechain: false, ts: null });
  /** `key` pressed where the focus is; whether something took it. */
  const press = async (key: string, init: KeyboardEventInit = {}): Promise<boolean> => {
    const e = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
    await fire(() => (document.activeElement ?? document.body).dispatchEvent(e));
    return e.defaultPrevented;
  };
  // a post selected, as j leaves it
  const select = (post: Element): void => {
    (post as HTMLElement).tabIndex = -1;
    (post as HTMLElement).focus();
  };
  const LONG = `<!-- topic site: the plan -->\n${['One.', '2', '3', '4', '5', '6', '7'].join('\n\n')}`;
  beforeEach(() => {
    document.body.insertAdjacentHTML('beforeend', '<div id="modal-root"></div>');
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: q === DESKTOP_QUERY }));
  });
  afterEach(() => {
    document.querySelector('#modal-root')?.remove();
  });

  it('r replies to the post selected as its ↩ does: its quote over the composer, focused, the r not typed; from its ⋮ too', async () => {
    await deskChat([said('The PR is ready'), user('deploy it')]);
    assert.equal(await press('r'), false, 'no post selected');
    select($('#chat-log .chat-assistant'));
    assert.equal(await press('r'), true);
    assert.equal(getQuote(key), quoteLine('you', 'The PR is ready'));
    assert.ok(document.activeElement === input(), 'in the composer, to type at once');
    $<HTMLElement>('#chat-log .chat-user .chat-more').focus();
    await press('r');
    assert.equal(getQuote(key), quoteLine('me', 'deploy it'));
  });

  it("Enter on the post selected opens its fold, and closes it again; on one with no fold, or on its ⋮, it isn't taken", async () => {
    await deskChat([said(LONG), said('Short.')]);
    const [folded, short] = [...container.querySelectorAll('#chat-log .chat-assistant')];
    const fold = (): string => folded.querySelector('[data-fold] > summary')!.textContent!;
    select(folded);
    assert.equal(await press('Enter'), true);
    assert.equal(fold(), 'Show less');
    await press('Enter');
    assert.match(fold(), /^Show more/);
    folded.querySelector<HTMLElement>('.chat-more')!.focus();
    assert.equal(await press('Enter'), false, "the ⋮'s own");
    assert.match(fold(), /^Show more/);
    select(short);
    assert.equal(await press('Enter'), false);
  });

  it("1…9 answer the Desk's open question as a tap: a multiSelect's ticked, a single choice's going on; Type something and Chat about this never", async () => {
    await desk(
      withPilot((p) => {
        p.headless!.pending!.questions[0].multiSelect = true;
        asking(SIZE)(p);
      }),
    );
    const ticked = (): string[] =>
      opts()
        .filter((b) => b.classList.contains('ask-opt-sent'))
        .map((b) => b.textContent!);
    assert.equal(await press('2', { repeat: true }), false, "a held key's repeats: never, nor a step after another");
    assert.deepEqual(ticked(), []);
    assert.equal(await press('2'), true);
    await press('1');
    await press('2');
    assert.deepEqual([question(), ticked()], ['Which fruit?', ['✓applered']], 'ticked and unticked: not sent, nor on');
    assert.equal(await press('3'), false, 'Type something');
    assert.equal(await press('4'), false, 'Chat about this');
    assert.ok(container.querySelector('#headless-prompt textarea') === null);
    await fire(() => next().click());
    assert.equal(question(), 'Size?');
    await press('2');
    assert.deepEqual(posts('answer'), [{ id: '1a2b3c4d', answers: { 'Which fruit?': 'apple', 'Size?': 'L' } }]);
  });

  it('1…9 never answer a permission: what it runs may be out of view', async () => {
    await desk(
      withPilot((p) => {
        p.headless!.pending = structuredClone(permission)!;
      }),
    );
    $('#headless-prompt .ask-opt').focus();
    for (const key of ['1', '2', '3', '4']) assert.equal(await press(key), false, key);
  });

  it('1…9 answer a question put off, opened, the focus in it', async () => {
    await desk(
      withPilot((p) => {
        const q = p.headless!.pending!;
        idle(p);
        p.headless!.deferred = [q];
      }),
    );
    await fire(() => $('[data-deferred] [data-action="question-expand"]').click());
    $('[data-deferred] .ask-opt').focus();
    assert.equal(await press('2'), true);
    assert.deepEqual(posts('answer'), [{ id: '1a2b3c4d', answers: { 'Which fruit?': 'cherry' } }]);
  });

  it('? shows the keys in a dialog, the other keys waiting under it, until Escape closes it', async () => {
    await desk(withPilot());
    assert.equal(await press('?', { shiftKey: true }), true);
    const list = document.querySelector('[role=dialog]')!;
    assert.match(list.textContent!, /Ctrl\+1…9.*j.*k.*r.*Enter.*1…9.*Esc.*\?.*Ctrl\+W.*Settings/s);
    assert.ok([...list.querySelectorAll('code')].some((c) => c.textContent === 'i'));
    assert.equal(await press('1'), false, "the question's under it");
    list.querySelector<HTMLElement>('button')!.focus(); // where Mantine's focus trap puts it
    await press('Escape');
    assert.equal(document.querySelector('[role=dialog]'), null);
  });

  describe('Escape with the focus in no field drops the reply over the composer, as its ×', () => {
    const QUOTE = quoteLine('you', 'The PR is ready');
    // a reply begun by r on the post j selected, then out of the composer
    beforeEach(async () => {
      await deskChat([said('<!-- topic site: the plan -->\nThe PR is ready')]);
      select($('#chat-log .chat-assistant'));
      await press('r');
      assert.equal(getQuote(key), QUOTE);
    });

    it('the first leaves the composer, the next drops the reply alone: the draft, the images, the repository and the post selected stay', async () => {
      await type(input(), 'my draft');
      await pick('a.png');
      await fire(() => setRepo(key, '/r/app'));
      await press('Escape');
      assert.ok(document.activeElement !== input());
      assert.equal(getQuote(key), QUOTE);
      const post = $<HTMLElement>('#chat-log .chat-assistant');
      select(post);
      assert.equal(await press('Escape'), true);
      assert.equal(getQuote(key), '');
      assert.ok(container.querySelector('#composer-quote') === null);
      assert.deepEqual([input().value, getDraft(key), getRepo(key)], ['my draft', 'my draft', '/r/app']);
      assert.equal(thumbs().length, 1);
      assert.ok(document.activeElement === post);
      assert.equal(await press('Escape'), false, 'nothing left to drop');
    });

    it("not a held one's repeats, an IME's, one with Ctrl, Alt, Meta or Shift, in another field, nor on a phone", async () => {
      await press('Escape');
      const held = async (init: KeyboardEventInit): Promise<void> => {
        await press('Escape', init);
        assert.equal(getQuote(key), QUOTE, JSON.stringify(init));
      };
      for (const on of ['repeat', 'isComposing', 'ctrlKey', 'altKey', 'metaKey', 'shiftKey'])
        await held({ [on]: true });
      await held({ keyCode: 229 });
      const field = document.body.appendChild(document.createElement('input'));
      onTestFinished(() => field.remove());
      field.focus();
      await held({});
      field.blur();
      vi.stubGlobal('matchMedia', () => ({ matches: false }));
      await held({});
    });

    it('one press, one thing: a menu, a dialog, a topic’s view and an answer of its own (Keep) go first', async () => {
      await press('Escape');
      const first = async (what: string, open: () => boolean): Promise<void> => {
        assert.ok(open(), `${what}: open`);
        await press('Escape');
        await vi.waitFor(() => assert.ok(!open(), `${what}: closed`)); // the menu fades
        assert.equal(getQuote(key), QUOTE, what);
      };
      await fire(() => $('#chat-log .chat-assistant .chat-more').click());
      await first('a menu', () => !!document.querySelector('[role=menu]'));
      await press('?', { shiftKey: true });
      document.querySelector<HTMLElement>('[role=dialog] button')!.focus();
      await first('a dialog', () => !!document.querySelector('[role=dialog]'));
      (document.activeElement as HTMLElement).blur();
      await fire(() => setTopic('pilot', 'site'));
      onTestFinished(() => setTopic('pilot', null));
      await first('a topic', () => !!container.querySelector('[data-topic-on]'));
      const keep = document.body.appendChild(document.createElement('button'));
      onTestFinished(() => keep.remove());
      keep.dataset.ownEscape = '';
      keep.focus();
      await press('Escape');
      assert.equal(getQuote(key), QUOTE, 'Keep');
      keep.blur();
      await press('Escape');
      assert.equal(getQuote(key), '');
    });
  });

  it('do nothing on a phone, mid-IME, nor typed in a field', async () => {
    await desk(withPilot());
    await fire(() => $('#headless-prompt-own').click());
    own().focus();
    assert.equal(await press('1'), false, 'typed');
    own().blur();
    assert.equal(await press('1', { isComposing: true }), false, "an IME's");
    assert.equal(await press('?', { keyCode: 229 }), false, "Safari's IME");
    vi.stubGlobal('matchMedia', () => ({ matches: false }));
    assert.equal(await press('1'), false, 'a phone');
    assert.equal(await press('?'), false);
    assert.ok(posts('answer').length === 0 && document.querySelector('[role=dialog]') === null);
  });
});

describe('around a headless orchestrator', () => {
  it('usageParts leaves out what is unknown', () => {
    const now = 1_000_000_000;
    assert.deepEqual(
      usageParts(
        {
          fiveHour: { utilization: 0.344, resetsAt: 0 },
          sevenDay: { utilization: 0.69, resetsAt: 0 },
          scoped: null,
          contextPct: null,
          at: now - 1000,
        },
        now,
      ),
      [
        { text: '5h 34%', stale: false },
        { text: '7d 69%', stale: false },
      ],
    );
    assert.deepEqual(
      usageParts(
        {
          fiveHour: null,
          sevenDay: null,
          scoped: [
            { name: 'Fable', utilization: 0.04, resetsAt: 0 },
            { name: 'Other', utilization: 0.5, resetsAt: 0 },
          ],
          contextPct: 7,
          at: now - 11 * 60_000,
        },
        now,
      ),
      [
        { text: 'fable 4%', stale: true },
        { text: 'other 50%', stale: true },
        { text: 'ctx 7%', stale: false },
      ],
    );
    assert.deepEqual(usageParts({ fiveHour: null, sevenDay: null, scoped: [], contextPct: null, at: 0 }, now), []);
  });

  it('resetRows says when each known limit resets: the time left and the clock time, or that it has reset', () => {
    const now = new Date(2026, 0, 15, 9, 0, 30).getTime(); // local: the clock times are
    const w = (utilization: number, resetsAt: number) => ({ utilization, resetsAt });
    assert.deepEqual(
      resetRows(
        {
          fiveHour: w(0.42, now + 45 * 60_000 - 30_000),
          sevenDay: w(0.34, now - 30_000),
          scoped: [{ name: 'Fable', ...w(0.04, now + 6 * 86_400_000 - 30_000) }],
          contextPct: 12,
          at: now - 1000,
        },
        now,
      ),
      [
        { name: '5h', used: '42%', when: 'resets in 45m · today 09:45' },
        { name: '7d', used: '34%', when: 'has reset (today 09:00)' },
        { name: 'fable', used: '4%', when: 'resets in 6d · 1/21 09:00' },
      ],
    );
    assert.deepEqual(resetRows({ fiveHour: w(0.1, 0), sevenDay: null, scoped: null, contextPct: 12, at: now }, now), [
      { name: '5h', used: '10%', when: 'reset time unknown' },
    ]);
    assert.deepEqual(resetRows({ fiveHour: null, sevenDay: null, scoped: null, contextPct: 12, at: now }, now), []);
  });

  it('untilText rounds up to whole minutes and names the two largest units', () => {
    const now = Date.UTC(2026, 0, 15, 9, 0, 30);
    const m = 60_000,
      h = 60 * m,
      d = 24 * h;
    assert.deepEqual(
      [
        1,
        30_000,
        m,
        m + 1,
        45 * m,
        h,
        h + 1,
        2 * h + 13 * m,
        23 * h + 59 * m + 1,
        d,
        3 * d + 4 * h + 59 * m,
        7 * d,
      ].map((ms) => untilText(now + ms, now)),
      ['1m', '1m', '1m', '2m', '45m', '1h', '1h1m', '2h13m', '1d', '1d', '3d4h', '7d'],
    );
    assert.deepEqual(
      [0, -1, -h].map((ms) => untilText(now + ms, now)),
      ['', '', ''],
    );
  });

  it('the Claude Code check reads as off when none has run or the last is over a day old', () => {
    const now = Date.now();
    assert.match(claudeCheckText(null, now), /none yet: the periodic check is off/);
    assert.match(
      claudeCheckText({ at: now - 60_000, version: '2.1.322', ok: true, failed: [] }, now),
      /^2\.1\.322 passed, 1m ago$/,
    );
    assert.match(
      claudeCheckText({ at: now - 30 * 3_600_000, version: '2.1.330', ok: false, failed: ['interrupt'] }, now),
      /^2\.1\.330 failed \(interrupt\), 30h ago: none since, the periodic check looks off$/,
    );
  });
});
