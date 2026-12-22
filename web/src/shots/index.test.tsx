// @vitest-environment happy-dom

import assert from 'node:assert/strict';
import { act } from 'react';
import { beforeAll, describe, it } from 'vitest';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true; // as render.ts, not imported: it loads store.ts

// A shot is drawn on the origin an app may be open on: its own storage must leave the app's alone.
describe('a shot', () => {
  const origin = window.localStorage;
  let store: typeof import('../shared/store.ts').store;
  beforeAll(async () => {
    origin.setItem('herdr_drafts', '{"home:personal":"unsent"}');
    origin.setItem('herdr_token', 'tok');
    origin.setItem('herdr_seen_done', '{"p3":7}'); // read by store.ts as it loads (the imports below)
    document.body.innerHTML = '<div id="app"></div>';
    location.hash = '#/shot';
    const { mount } = await import('./index.tsx');
    ({ store } = await import('../shared/store.ts'));
    assert.ok(store.seenDone.p3 === 7, 'store.ts read the origin’s');
    await act(() => mount());
  });

  it('draws the catalog at #/shot', () => assert.equal(document.body.dataset.shot, 'index'));
  it('leaves the origin’s storage as it was', () =>
    assert.equal(origin.getItem('herdr_drafts'), '{"home:personal":"unsent"}'));

  it('starts from a storage of its own holding the token alone', () => {
    assert.equal(localStorage.getItem('herdr_drafts'), null);
    assert.equal(localStorage.getItem('herdr_token'), 'tok');
  });

  it('starts with no seen-done', () => assert.deepEqual(store.seenDone, {}));
});
