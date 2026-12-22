// @vitest-environment happy-dom
// The shell (app/App.tsx) opened without a token: the token screen, signing in, and the reconnect
// banner, which never shows over the token screen. The tests run in order on one started app.

import assert from 'node:assert/strict';
import { act, StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { afterAll, beforeAll, describe, it, vi } from 'vitest';
import { holdBridge } from '../../test/bridge.ts';
import { state } from '../../test/contract.gen.ts';
import { mantine } from '../../test/render.ts'; // and the act environment
import { answerAll } from '../../test/shell.ts';
import { emit, store } from '../shared/store.ts';
import { App, start } from './App.tsx';

vi.mock('../shared/ws.ts', () => ({ onWsMessage: () => () => {}, wsConnect: () => {}, wsSendWatch: () => {} }));

const reqs = holdBridge();
const answer = (url: string, body: unknown, status?: number): Promise<void> => answerAll(reqs, url, body, status);
const $ = (sel: string): HTMLElement | null => document.querySelector<HTMLElement>(sel);
const banner = (): boolean => $('#reconnect-banner')!.classList.contains('visible');
async function signIn(token: string): Promise<void> {
  ($('#token-input') as HTMLInputElement).value = token;
  await act(async () => {
    ($('#token-form') as HTMLFormElement).requestSubmit();
  });
}

describe('App without a token', () => {
  beforeAll(async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }); // the app's timers are the test's
    document.body.innerHTML = '<div id="app"></div><div id="modal-root"></div>';
    location.hash = '#/desk/work'; // stopped
    start();
    await act(async () => {
      createRoot(document.getElementById('app')!).render(<StrictMode>{mantine(<App />)}</StrictMode>);
    });
  });
  afterAll(() => {
    vi.useRealTimers();
  });

  it('opens on the token screen', () => assert.ok($('#screen #screen-login')));

  it('hides the topbar over the token screen', () => assert.equal($('#topbar')!.style.display, 'none'));

  it('shows no banner over the token screen while the link is down', async () => {
    await act(async () => emit());
    assert.equal(banner(), false);
  });

  it('says why on the token screen when a sign-in fails with other than a 401', async () => {
    await signIn('tok-0');
    await answer('/api/state', {}, 500);
    assert.equal($('.login-subtitle')!.textContent, 'Could not connect. Check the token and try again.');
    assert.equal(banner(), false);
  });

  it('stores the token signed in with', async () => {
    await signIn('tok-1');
    assert.equal(localStorage.getItem('herdr_token'), 'tok-1');
  });

  it('routes off the token screen, its topbar back, once the first State comes', async () => {
    await answer('/api/state', state);
    assert.ok($('#screen #screen-desk-stopped'));
    assert.equal($('#topbar')!.style.display, '');
    assert.equal(store.view.screen, 'pane');
  });

  it('shows the banner off the token screen while the link is down', () => assert.equal(banner(), true));

  it('signs in afresh with the connect link opened over the app, its token out of the address at once (a fragment loads no page)', async () => {
    const changed = new Promise((r) => addEventListener('hashchange', r, { once: true })); // after the app's own listener
    location.hash = '#token=tok-link';
    await act(async () => {
      vi.advanceTimersByTime(1);
      await changed;
    });
    assert.equal(localStorage.getItem('herdr_token'), 'tok-link');
    assert.ok(!location.href.includes('tok-link'), location.href);
    await answer('/api/state', state);
    assert.equal(location.hash, '#/desk/work');
    assert.ok($('#screen #screen-desk-stopped'));
  });

  it("only takes the token out of the address when the link's is the one signed in with: no sign-in again", async () => {
    const n = reqs.length;
    const changed = new Promise((r) => addEventListener('hashchange', r, { once: true }));
    location.hash = '#token=tok-link';
    await act(async () => {
      vi.advanceTimersByTime(1);
      await changed;
    });
    assert.ok(!location.href.includes('tok-link'), location.href);
    assert.equal(reqs.length, n);
    assert.equal(store.appState === null, false);
  });
});
