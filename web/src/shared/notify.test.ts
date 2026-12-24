// @vitest-environment happy-dom

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, vi } from 'vitest';
import { messages, state } from '../../test/contract.gen.ts';
import type { AskQuestion } from '../transcript.ts';
import type { WsAgentStatusMessage, WsOrchestratorAlertMessage } from '../types.ts';
import { DESKTOP_QUERY } from './composer-keys.ts';
import {
  clearToasts,
  dismissNotificationsForPane,
  getToasts,
  notifyAgentStatus,
  notifyOrchestratorAlert,
} from './notify.ts';
import { store } from './store.ts';

// the bridge's agent_status pushes: p3 working → done (labelled), p9 unknown → blocked (no labels)
const [done, blocked] = messages.filter((m): m is WsAgentStatusMessage => m.type === 'agent_status');
const working: WsAgentStatusMessage = { ...done, from: 'idle', to: 'working' };
const alert = (name: string, kind: string, message: string): WsOrchestratorAlertMessage => ({
  type: 'orchestrator_alert',
  name,
  kind,
  message,
});

let hidden: boolean;
let focused: boolean;
let pc: boolean;
let shown: Array<{ title: string; body?: string; tag?: string; renotify?: boolean }>;
let closed: string[];
const settle = () => new Promise((r) => setTimeout(r, 0));
const closing = { getNotifications: async ({ tag }: { tag: string }) => [{ close: () => closed.push(tag) }] };
const worker = (getRegistration: () => Promise<unknown>): void => {
  Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: { getRegistration } });
};
/** Page notifications (`new Notification()`), as made. */
function pageNotifications(): Array<{ onclick: () => void }> {
  const made: Array<{ onclick: () => void }> = [];
  vi.stubGlobal(
    'Notification',
    Object.assign(
      function (this: { onclick: () => void; addEventListener: () => void; close: () => void }) {
        this.addEventListener = () => {};
        this.close = () => {};
        made.push(this);
      },
      { permission: 'granted' },
    ),
  );
  return made;
}

describe('notify', () => {
  beforeEach(() => {
    clearToasts();
    store.view.activePaneId = null;
    store.view.settingsOpen = false;
    store.appState = null;
    hidden = true;
    focused = false;
    pc = true;
    shown = [];
    closed = [];
    localStorage.setItem('herdr_notifications', 'true');
    vi.stubGlobal('Notification', { permission: 'granted' });
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: pc && q === DESKTOP_QUERY }));
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
    document.hasFocus = () => focused;
    worker(async () => ({
      showNotification: async (title: string, o: NotificationOptions & { renotify?: boolean }) => {
        shown.push({ title, body: o.body, tag: o.tag, renotify: o.renotify });
      },
      ...closing,
    }));
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    store.view.settingsOpen = false;
    store.appState = null;
    delete (document as { hidden?: boolean }).hidden;
    delete (document as { hasFocus?: unknown }).hasFocus;
    delete (navigator as { serviceWorker?: unknown }).serviceWorker;
  });

  it('notifies blocked and done while hidden, tagged with the pane and alerting again', async () => {
    notifyAgentStatus(done);
    notifyAgentStatus(blocked);
    await settle();
    assert.deepEqual(shown, [
      { title: 'Claude Code done', body: 'repo-wt-feat / feat', tag: 'p3', renotify: true },
      { title: 'Agent blocked', body: '', tag: 'p9', renotify: true },
    ]);
  });

  // no focus: another window is in use (this one on another monitor, or on a workspace in the back, never `hidden` there),
  // or the browser's own UI or its devtools are
  it.each<[string, boolean, boolean, boolean, number]>([
    ["a PC's, hidden", true, true, false, 1],
    ["a PC's, in view without the focus", true, false, false, 1],
    ["a PC's, in use", true, false, true, 0],
    ["a phone's, hidden", false, true, false, 1],
    ["a phone's, in view without the focus (its notification shade down)", false, false, false, 0],
    ["a phone's, in use", false, false, true, 0],
  ])('notifies or not in a window: %s', async (_, isPc, isHidden, hasFocus, n) => {
    [pc, hidden, focused] = [isPc, isHidden, hasFocus];
    notifyAgentStatus(done);
    notifyOrchestratorAlert(alert('pilot', 'silent', 'no event'));
    await settle();
    assert.equal(shown.length, 2 * n);
  });

  describe('with several windows of the app, asking the service worker (sw.ts) which one tells it', () => {
    let asked: unknown[];
    /** A service worker that answers `says` (undefined: an older one, which never does). */
    const active = (says?: boolean) => ({
      postMessage: (msg: unknown, [port]: MessagePort[]) => {
        asked.push(msg);
        if (says !== undefined) port.postMessage(says);
      },
    });
    const withActive = (says?: boolean): void =>
      worker(async () => ({
        active: active(says),
        showNotification: async (title: string) => {
          shown.push({ title });
        },
        ...closing,
      }));
    beforeEach(() => {
      asked = [];
    });

    it.each<[string, boolean, boolean, number, unknown[]]>([
      ['tells it when it is the one to', true, true, 1, [{ tell: 'p3 Claude Code done repo-wt-feat / feat' }]],
      [
        'stays quiet when another is in use or told it',
        true,
        false,
        0,
        [{ tell: 'p3 Claude Code done repo-wt-feat / feat' }],
      ],
      ['asks nothing on a phone', false, false, 1, []],
    ])('%s', async (_, isPc, says, n, msgs) => {
      pc = isPc;
      withActive(says);
      notifyAgentStatus(done);
      await vi.waitFor(() => assert.equal(isPc ? asked.length : shown.length, 1));
      await new Promise((r) => setTimeout(r, 20)); // the answer's way back
      assert.equal(shown.length, n);
      assert.deepEqual(asked, msgs);
    });

    it('tells it when no answer comes (an older service worker)', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout'] });
      try {
        withActive();
        notifyAgentStatus(done);
        await vi.advanceTimersByTimeAsync(2_900);
        assert.equal(shown.length, 0);
        await vi.advanceTimersByTimeAsync(200);
        assert.equal(shown.length, 1);
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe("says in a blocked Desk's notification what it asks, after its name", () => {
    const ask = (question: string): AskQuestion => ({ question, header: '', multiSelect: false, options: [] });
    const deskBlocked: WsAgentStatusMessage = {
      ...done,
      paneId: 'hl:personal',
      agent: 'Personal',
      to: 'blocked',
      workspaceLabel: 'Personal',
      tabLabel: null,
    };
    const long = '👍'.repeat(200);
    const asked = (...questions: AskQuestion[]) => ({ id: 'q1', questions });
    it.each<[string, ReturnType<typeof asked> | null, string]>([
      ['its question', asked(ask('Which fruit?')), 'Personal: Which fruit?'],
      ['several', asked(ask('Which fruit?'), ask('What size?')), 'Personal: Which fruit? / What size?'],
      [
        'one of several lines, on one',
        asked(ask('Which fruit?\n\n- apple\n\tor cherry')),
        'Personal: Which fruit? - apple or cherry',
      ],
      ['a long one, cut between characters', asked(ask(long)), `Personal: ${'👍'.repeat(160)}…`],
      ['none any more: its name alone', null, 'Personal'],
      ['one the bridge read no question in: its name alone', { id: 'q1', questions: null as never }, 'Personal'],
    ])('%s', async (_, pending, body) => {
      const s = structuredClone(state);
      s.orchestrators[0].headless.pending = pending;
      store.appState = s;
      notifyAgentStatus(deskBlocked);
      await settle();
      assert.deepEqual(
        shown.map((n) => [n.title, n.body, n.tag]),
        [['Personal blocked', body, 'hl:personal']],
      );
    });

    it('but not in its done, nor in a worker’s blocked', async () => {
      const s = structuredClone(state);
      s.orchestrators[0].headless.pending = asked(ask('Which fruit?'));
      store.appState = s;
      notifyAgentStatus({ ...deskBlocked, to: 'done' });
      notifyAgentStatus({ ...done, to: 'blocked' });
      await settle();
      assert.deepEqual(
        shown.map((n) => n.body),
        ['Personal', 'repo-wt-feat / feat'],
      );
    });
  });

  it.each([
    ["a Desk's warning, tagged with its pane", alert('pilot', 'silent', 'no event'), 'pilot: silent|hl:pilot'],
    [
      "a to-do reminder, tagged with its Desk's route",
      alert('pilot', 'todo', 'rotate the key'),
      'pilot: todo|#/desk/pilot',
    ],
    [
      'a failed check, tagged with #/settings',
      alert('', 'canary', 'interrupt failed'),
      'Claude Code check failed|#/settings',
    ],
  ])('notifies %s while hidden', async (_, msg, want) => {
    notifyOrchestratorAlert(msg);
    await settle();
    assert.deepEqual(
      shown.map((n) => `${n.title}|${n.tag}`),
      [want],
    );
  });

  it("opens Settings at a click on a failed check's page notification, without a SW registration", async () => {
    const made = pageNotifications();
    worker(async () => undefined);
    vi.stubGlobal('focus', () => {});
    location.hash = '#/desk/personal';
    notifyOrchestratorAlert(alert('', 'canary', 'interrupt failed'));
    await settle();
    made[0].onclick();
    assert.equal(location.hash, '#/settings');
  });

  it.each<[string, () => void, WsAgentStatusMessage]>([
    [
      'the window in use',
      () => {
        hidden = false;
        focused = true;
      },
      done,
    ],
    [
      'notifications turned off',
      () => {
        localStorage.setItem('herdr_notifications', 'false');
      },
      done,
    ],
    [
      'notifications not permitted',
      () => {
        vi.stubGlobal('Notification', { permission: 'default' });
      },
      done,
    ],
    ['a status other than blocked or done', () => {}, working],
  ])('notifies nothing with %s', async (_, set, msg) => {
    set();
    notifyAgentStatus(msg);
    await settle();
    assert.deepEqual(shown, []);
  });

  it('toasts no status push or alert, the window in use or not', () => {
    for (const inUse of [true, false]) {
      [hidden, focused] = [!inUse, inUse];
      notifyAgentStatus(working);
      notifyAgentStatus(done);
      notifyOrchestratorAlert(alert('pilot', 'silent', 'no event'));
    }
    assert.deepEqual(getToasts(), []);
  });

  it.each<[string, string, boolean, () => void, string[]]>([
    [
      "closes a pane's notification registered as its window comes into use",
      'p3',
      false,
      () => notifyAgentStatus(done),
      ['p3'],
    ],
    [
      "closes a Desk's to-do reminder notification registered as the page shows it",
      'hl:pilot',
      false,
      () => notifyOrchestratorAlert(alert('pilot', 'todo', 'rotate the key')),
      ['#/desk/pilot'],
    ],
    [
      'keeps a notification registered as the page shows the pane Settings covers',
      'p3',
      true,
      () => notifyAgentStatus(done),
      [],
    ],
  ])('%s', async (_, pane, covered, notify, tags) => {
    worker(async () => ({
      showNotification: async () => {
        [hidden, focused] = [false, true];
      },
      ...closing,
    }));
    store.view.activePaneId = pane;
    store.view.settingsOpen = covered;
    notify();
    await settle();
    await settle();
    assert.deepEqual(closed, tags);
  });

  it('shows a notification for the pane Settings covers when the page shows as the registration resolves', async () => {
    const tags: string[] = [];
    const reg = {
      showNotification: async (_t: string, o: NotificationOptions) => {
        tags.push(o.tag!);
      },
      getNotifications: async () => [],
    };
    worker(async () => {
      [hidden, focused] = [false, true];
      return reg;
    });
    store.view.activePaneId = 'p3';
    store.view.settingsOpen = true;
    notifyAgentStatus(done);
    await settle();
    await settle();
    assert.deepEqual(tags, ['p3']);
  });

  it.each([
    ['makes a page notification for the pane Settings covers', true, 1],
    ['makes none for the pane in sight', false, 0],
  ])('%s when the registration fails as the page shows', async (_, covered, n) => {
    const made = pageNotifications();
    worker(async () => {
      [hidden, focused] = [false, true];
      throw new Error('no worker');
    });
    store.view.activePaneId = 'p3';
    store.view.settingsOpen = covered;
    notifyAgentStatus(done);
    await settle();
    assert.equal(made.length, n);
  });

  it.each([
    ["a pane's notifications", 'p3', ['p3']],
    ["a Desk's notifications and its to-do reminders", 'hl:pilot', ['hl:pilot', '#/desk/pilot']],
  ])('closes %s as it opens', async (_, pane, tags) => {
    dismissNotificationsForPane(pane);
    await settle();
    assert.deepEqual(closed, tags);
  });
});
