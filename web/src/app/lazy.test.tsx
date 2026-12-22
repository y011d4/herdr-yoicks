// @vitest-environment happy-dom

import assert from 'node:assert/strict';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, it, vi } from 'vitest';
import { fire, mantine, render } from '../../test/render.ts';
import { lazyScreen, prefetchScreens } from './lazy.tsx';

const Hello = ({ who }: { who: string }) => <p data-hello>hello {who}</p>;

/** A load that waits for the test (`resolve`/`reject`), counting its calls. */
function held() {
  let settle: { resolve: (c: typeof Hello) => void; reject: (e: Error) => void } | null = null;
  const load = vi.fn(
    () =>
      new Promise<typeof Hello>((resolve, reject) => {
        settle = { resolve, reject };
      }),
  );
  return {
    load,
    resolve: () => fire(() => settle!.resolve(Hello)),
    reject: () => fire(() => settle!.reject(new Error('gone'))),
  };
}

const shown = (el: HTMLElement): string | null => el.querySelector('[data-hello]')?.textContent ?? null;
const lazyState = (el: HTMLElement): string | null =>
  el.querySelector('[data-lazy]')?.getAttribute('data-lazy') ?? null;

afterEach(() => {
  vi.restoreAllMocks();
});

describe('a lazy screen', () => {
  it('shows a spinner until its chunk is in, then the screen with its props', async () => {
    const { load, resolve } = held();
    const Screen = lazyScreen(load);
    const { container, unmount } = await render(<Screen who="there" />);
    assert.ok(lazyState(container) === 'loading' && shown(container) === null);
    await resolve();
    assert.ok(shown(container) === 'hello there' && lazyState(container) === null);
    await unmount();
  });

  it('is loaded once, by its first mount or by prefetchScreens; once in, a mount draws it at once', async () => {
    const { load, resolve } = held();
    const Screen = lazyScreen(load);
    const first = await render(<Screen who="a" />);
    const prefetched = prefetchScreens();
    await resolve();
    await prefetched;
    assert.equal(load.mock.calls.length, 1);
    await first.unmount();
    // a synchronous render: a screen still loading would show its spinner here
    const container = document.body.appendChild(document.createElement('div'));
    const root = createRoot(container);
    act(() => root.render(mantine(<Screen who="b" />)));
    assert.ok(shown(container) === 'hello b' && lazyState(container) === null);
    assert.equal(load.mock.calls.length, 1);
    act(() => root.unmount());
    container.remove();
  });

  it('that fails says so with Reload, and loads again as it mounts next', async () => {
    const { load, reject, resolve } = held();
    const Screen = lazyScreen(load);
    const reload = vi.spyOn(location, 'reload').mockImplementation(() => {});
    const failed = await render(<Screen who="a" />);
    await reject();
    assert.equal(lazyState(failed.container), 'failed');
    await fire(() => failed.container.querySelector('button')!.click());
    assert.equal(reload.mock.calls.length, 1);
    await failed.unmount();
    const again = await render(<Screen who="b" />);
    assert.ok(load.mock.calls.length === 2 && lazyState(again.container) === 'loading');
    await resolve();
    assert.equal(shown(again.container), 'hello b');
    await again.unmount();
  });
});
