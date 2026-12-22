// @vitest-environment happy-dom

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, vi } from 'vitest';
import { messages } from '../../test/contract.gen.ts';
import type { WsAgentStatusMessage, WsOrchestratorAlertMessage } from '../types.ts';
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
    hidden = true;
    shown = [];
    closed = [];
    localStorage.setItem('herdr_notifications', 'true');
    vi.stubGlobal('Notification', { permission: 'granted' });
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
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
    delete (document as { hidden?: boolean }).hidden;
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
      'the page visible',
      () => {
        hidden = false;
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

  it('toasts no status push or alert, the page visible or not', () => {
    for (const h of [false, true]) {
      hidden = h;
      notifyAgentStatus(working);
      notifyAgentStatus(done);
      notifyOrchestratorAlert(alert('pilot', 'silent', 'no event'));
    }
    assert.deepEqual(getToasts(), []);
  });

  it.each<[string, string, boolean, () => void, string[]]>([
    [
      "closes a pane's notification registered as the page shows it",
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
        hidden = false;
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
      hidden = false;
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
      hidden = false;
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
