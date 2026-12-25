// sw.ts's part of a notification (shared/notify.ts): which of a PC's windows tells it, and where a tap on it goes. The rest
// of sw.ts is checked by e2e. It runs here on a made-up `self`.
import assert from 'node:assert/strict';
import { beforeEach, describe, it, vi } from 'vitest';

interface Client {
  id: string;
  url: string;
  focused: boolean;
}
let clients: Client[];
let went: string[]; // a tap's: the window focused, what it was told, the one opened
const on: Record<string, (e: unknown) => void> = {};

/** Window `by` asks to tell `what`: the service worker's answer. */
const ask = (by: string, what = 'p3 Claude Code done'): Promise<unknown> =>
  new Promise((answer) => {
    on.message({
      data: { tell: what },
      source: { id: by },
      ports: [{ postMessage: answer }],
      waitUntil: () => {},
    });
  });
const app = (id: string, focused = false): Client => ({ id, url: 'http://pc.example/', focused });
const review = (focused = false): Client => ({ id: 'r', url: 'http://pc.example/crit/r1/', focused });
const health: Client = { id: 'h', url: 'http://pc.example/healthz', focused: true };

describe('a notification, in the service worker', () => {
  beforeEach(async () => {
    went = [];
    vi.resetModules(); // what was told before, forgotten
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.stubGlobal('__SW_VERSION__', 'v');
    vi.stubGlobal('__SW_ASSETS__', []);
    vi.stubGlobal('self', {
      addEventListener: (type: string, fn: (e: unknown) => void) => {
        on[type] = fn;
      },
      clients: {
        // as a browser's: every tab and window, not only those this service worker controls yet
        matchAll: async (o: { type?: string; includeUncontrolled?: boolean }) =>
          o.type === 'window' && o.includeUncontrolled
            ? clients.map((c) => ({
                ...c,
                focus: () => went.push(`focus ${c.id}`),
                postMessage: (m: { url: string }) => went.push(`${c.id} ${m.url}`),
              }))
            : [],
        openWindow: async (url: string) => went.push(`open ${url}`),
      },
    });
    const sw = './sw.ts'; // no static import: it is typed as a service worker (tsconfig.sw.json)
    await import(sw);
    return () => {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    };
  });

  it('told by none of the windows while one of them is in use', async () => {
    clients = [app('a', true), app('b'), app('c')];
    assert.deepEqual([await ask('b'), await ask('c')], [false, false]);
  });

  it('its own window come into use meanwhile left to that window (Settings may cover the pane)', async () => {
    clients = [app('a', true), app('b')];
    assert.equal(await ask('a'), true);
  });

  it('told by one, with none in use', async () => {
    clients = [app('a'), app('b'), app('c')];
    assert.deepEqual(await Promise.all([ask('b'), ask('a'), ask('c')]), [true, false, false]);
  });

  it.each([
    ['a crit review', review(true)],
    ['an answer of the bridge’s', health],
  ])('told while %s is in use: it is not the app', async (_, inUse) => {
    clients = [inUse, app('a')];
    assert.equal(await ask('a'), true);
  });

  it('told for each pane and each status', async () => {
    clients = [app('a'), app('b')];
    assert.deepEqual(
      [await ask('a'), await ask('b', 'p4 Claude Code done'), await ask('b', 'p3 Claude Code blocked')],
      [true, true, true],
    );
  });

  it('told again: at once by the window that told it, by another once the first is not just now', async () => {
    clients = [app('a'), app('b')];
    assert.deepEqual([await ask('a'), await ask('b'), await ask('a'), await ask('b')], [true, false, true, false]);
    vi.advanceTimersByTime(6_000);
    assert.equal(await ask('b'), true);
  });

  it('told again at once by another window when the one that told it has gone', async () => {
    clients = [app('a'), app('b')];
    assert.equal(await ask('a'), true);
    clients = [app('b')];
    assert.equal(await ask('b'), true);
  });

  it.each<[string, Client[], string[]]>([
    ['the app window used last', [app('b'), app('a')], ['focus b', 'b #/pane/p3']],
    ['the app, not a crit review used after it', [review(true), app('a')], ['focus a', 'a #/pane/p3']],
    [
      'the app at /index.html',
      [health, { ...app('a'), url: 'http://pc.example/index.html' }],
      ['focus a', 'a #/pane/p3'],
    ],
    ['a new window, with only a crit review open', [review(true)], ['open /#/pane/p3']],
  ])('a tap goes to %s', async (_, open, want) => {
    clients = open;
    let done: Promise<unknown> | undefined;
    on.notificationclick({
      notification: { tag: 'p3', close: () => {} },
      waitUntil: (p: Promise<unknown>) => {
        done = p;
      },
    });
    await done;
    assert.deepEqual(went, want);
  });

  it.each(['/api/state', '/crit/r1/', '/page/0a1b'])('leaves %s to the browser, never cached', (path) => {
    const respondWith = vi.fn();
    on.fetch({ request: { url: `http://pc.example${path}`, method: 'GET' }, respondWith });
    assert.equal(respondWith.mock.calls.length, 0);
  });
});
