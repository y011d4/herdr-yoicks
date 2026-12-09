// @vitest-environment happy-dom
// The shell (app/App.tsx) opened without a token: the token screen, signing in, and the reconnect
// banner, which never shows over the token screen. The tests run in order on one started app.
import { afterAll, beforeAll, describe, it, vi } from 'vitest';
import assert from 'node:assert/strict';
import { StrictMode, act } from 'react';
import { createRoot } from 'react-dom/client';
import { emit, store } from '../shared/store.ts';
import { App, start } from './App.tsx';
import { state } from '../../test/contract.gen.ts';
import { mantine, settle } from '../../test/render.ts'; // and the act environment

vi.mock('../shared/ws.ts', () => ({ onWsMessage: () => () => {}, wsConnect: () => {}, wsSendWatch: () => {} }));

// The bridge: every request waits until the test answers it.
interface Req { url: string; answered: boolean; answer: (status: number, body: unknown) => void }
const reqs: Req[] = [];
vi.stubGlobal('fetch', (url: string) => new Promise((res) => {
  reqs.push({ url, answered: false, answer: (status, body) => res({ ok: status < 400, status, json: async () => body }) });
}));
async function answer(url: string, body: unknown, status = 200): Promise<void> {
  const r = reqs.find((q) => !q.answered && q.url === url);
  assert.ok(r, `no open request ${url}`);
  r.answered = true;
  await act(async () => r.answer(status, body));
  await settle();
}
const $ = (sel: string): HTMLElement | null => document.querySelector<HTMLElement>(sel);
const banner = (): boolean => $('#reconnect-banner')!.classList.contains('visible');
async function signIn(token: string): Promise<void> {
  ($('#token-input') as HTMLInputElement).value = token;
  await act(async () => { ($('#token-form') as HTMLFormElement).requestSubmit(); });
}

describe('App without a token', () => {
  beforeAll(async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }); // the app's timers are the test's
    document.body.innerHTML = '<div id="app"></div><div id="modal-root"></div>';
    location.hash = '#/desk/work'; // stopped
    start();
    await act(async () => { createRoot(document.getElementById('app')!).render(<StrictMode>{mantine(<App />)}</StrictMode>); });
  });
  afterAll(() => { vi.useRealTimers(); });

  it('opens on the token screen', () => {
    assert.ok($('#screen #screen-login'));
    assert.match($('.login-subtitle')!.textContent!, /Enter the access token/);
  });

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
});
