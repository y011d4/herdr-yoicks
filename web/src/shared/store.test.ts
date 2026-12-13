// @vitest-environment happy-dom
import { it, vi } from 'vitest';
import assert from 'node:assert/strict';

it.each(['5', '"p1"', '[7]', 'true'])('reads a stored seen-done of %s, no object, as none', async (stored) => {
  localStorage.setItem('herdr_seen_done', stored);
  vi.resetModules(); // store.ts reads it as it loads
  const { store } = await import('./store.ts');
  assert.deepEqual(store.seenDone, {});
});
