// sw.ts's part of a notification (shared/notify.ts): which of a PC's windows tells it. The rest of sw.ts is checked by
// e2e. It runs here on a made-up `self`.
import assert from 'node:assert/strict';
import { beforeEach, describe, it, vi } from 'vitest';

interface Client {
  id: string;
  url: string;
  focused: boolean;
}
let clients: Client[];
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

describe("which of a PC's windows tells a notification", () => {
  beforeEach(async () => {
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
          o.type === 'window' && o.includeUncontrolled ? clients : [],
      },
    });
    const sw = './sw.ts'; // no static import: it is typed as a service worker (tsconfig.sw.json)
    await import(sw);
    return () => {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    };
  });

  it('none while one of them is in use', async () => {
    clients = [app('a', true), app('b'), app('c')];
    assert.deepEqual([await ask('b'), await ask('c')], [false, false]);
  });

  it('one, with none in use', async () => {
    clients = [app('a'), app('b'), app('c')];
    assert.deepEqual(await Promise.all([ask('b'), ask('a'), ask('c')]), [true, false, false]);
  });

  it('a crit review in use is not the app in use', async () => {
    clients = [app('a'), { id: 'r', url: 'http://pc.example/crit/r1/', focused: true }];
    assert.equal(await ask('a'), true);
  });

  it('each of its own: another pane, another status', async () => {
    clients = [app('a'), app('b')];
    assert.deepEqual(
      [await ask('a'), await ask('b', 'p4 Claude Code done'), await ask('b', 'p3 Claude Code blocked')],
      [true, true, true],
    );
  });

  it('the same again: at once from the window that told it, from another once the first is not just now', async () => {
    clients = [app('a'), app('b')];
    assert.deepEqual([await ask('a'), await ask('b'), await ask('a'), await ask('b')], [true, false, true, false]);
    vi.advanceTimersByTime(6_000);
    assert.equal(await ask('b'), true);
  });
});
