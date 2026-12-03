// @vitest-environment happy-dom
import { describe, it } from 'vitest';
import assert from 'node:assert/strict';
import { act } from 'react';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true; // as render.ts, not imported: it loads store.ts

// The PR screenshots' build (shots.tsx) draws a component alone at #/shot/<name>, on the origin an app may be open on.
describe('a shot', () => {
  it('starts from a storage of its own: the origin’s (an app’s unsent draft on it) is left as it was', async () => {
    const origin = window.localStorage;
    origin.setItem('herdr_drafts', '{"home:personal":"unsent"}');
    origin.setItem('herdr_token', 'tok');
    // what the app saved there, which store.ts reads as it loads (the imports below): a shot draws without it
    origin.setItem('herdr_seen_done', '{"p3":7}');
    origin.setItem('herdr_threads_collapsed', '1');
    document.body.innerHTML = '<div id="app"></div>';
    location.hash = '#/shot';
    const { mount } = await import('../src/shots.tsx');
    const { store } = await import('../src/store.ts');
    assert.ok(store.seenDone.p3 === 7 && store.threadsCollapsed, 'store.ts read the origin’s');
    await act(() => mount());
    assert.equal(document.body.dataset.shot, 'index');
    assert.equal(origin.getItem('herdr_drafts'), '{"home:personal":"unsent"}');
    assert.equal(localStorage.getItem('herdr_drafts'), null, 'the shot’s own storage has no draft');
    assert.equal(localStorage.getItem('herdr_token'), 'tok', 'and the token, for the api');
    assert.deepEqual(store.seenDone, {});
    assert.equal(store.threadsCollapsed, false);
  });
});
