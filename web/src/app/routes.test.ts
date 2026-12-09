import { describe, it } from 'vitest';
import assert from 'node:assert/strict';
import { isOverlay, nextOverlayBase, nextOverlayOverBase, paneRoute, resolveRoute } from './routes.ts';
import type { AppState, OrchestratorView } from '../types.ts';

/** An orchestrator, running (its pane hl:<name>) when `pane` is given, else stopped. */
const orch = (name: string, pane: string | null): OrchestratorView => ({ name, label: '', paneId: pane && `hl:${name}`, agents: [], todos: [],
  headless: { status: pane ? 'idle' : 'stopped', completionSeq: 0, pending: null, usage: null, warnings: [], model: '', activeModel: '', models: [], compact: null } });
const state = (...orchestrators: OrchestratorView[]): AppState => ({
  connected: true, herdr: { version: null, protocol: null }, focused: { workspaceId: null, tabId: null, paneId: null },
  workspaces: [], orchestrators, claudeCheck: null, purposes: {}, models: {}, version: 'dev',
});
const replace = (hash: string) => ({ kind: 'redirect', hash, replace: true });

describe('resolveRoute', () => {
  const three = state(orch('a', 'p1'), orch('stopped', null), orch('b', 'p2'));
  const defaults: Array<[string, AppState, string | null, unknown]> = [
    ['the Desk used last', three, 'b', replace('#/desk/b')],
    ['the Desk used last, stopped', three, 'stopped', replace('#/desk/stopped')],
    ['the first running Desk with none used last', three, null, replace('#/desk/a')],
    ['the first running Desk once the one used last is gone', three, 'gone', replace('#/desk/a')],
    ['the Desk by its encoded name', state(orch('wc o1', 'p1')), null, replace('#/desk/wc%20o1')],
    ['the first configured Desk with none running', state(orch('x', null), orch('y', null)), null, replace('#/desk/x')],
    ['the screen for no Desk, not a spinner that never ends', state(), null, { kind: 'none' }],
    ['the screen for no Desk with one used last gone', state(), 'gone', { kind: 'none' }],
  ];
  for (const hash of ['', '#/desk']) {
    for (const [what, s, last, want] of defaults) {
      it(`${hash || '(empty)'} opens ${what}`, () => assert.deepEqual(resolveRoute(hash, s, last), want));
    }
  }

  for (const hash of ['', '#/desk', '#/desk/a']) {
    it(`${hash || '(empty)'} waits for the first State`, () => assert.deepEqual(resolveRoute(hash, null, 'a'), { kind: 'loading' }));
  }

  const s = state(orch('a', 'p1'), orch('stopped', null), orch('wc o1', 'p3'));
  for (const [what, hash, want] of [
    ["a running orchestrator's Desk on its pane", '#/desk/a', { kind: 'desk', name: 'a', paneId: 'hl:a' }],
    ['a Desk by its decoded name', '#/desk/wc%20o1', { kind: 'desk', name: 'wc o1', paneId: 'hl:wc o1' }],
    ["a stopped orchestrator's Desk without a pane", '#/desk/stopped', { kind: 'desk', name: 'stopped', paneId: null }],
    ["an orchestrator's pane (hl:<name>) as its Desk, in its place", '#/pane/hl%3Aa', replace('#/desk/a')],
    ['any other pane', '#/pane/p2', { kind: 'pane', paneId: 'p2' }],
    ['a pane by its decoded id', '#/pane/w%3A1%2F2', { kind: 'pane', paneId: 'w:1/2' }],
  ] as const) {
    it(`opens ${what}`, () => assert.deepEqual(resolveRoute(hash, s, null), want));
  }

  it('opens a pane before the first State', () => {
    assert.deepEqual(resolveRoute('#/pane/p1', null, null), { kind: 'pane', paneId: 'p1' });
  });

  it('opens Settings with or without a State or a Desk', () => {
    for (const st of [s, null, state()]) assert.deepEqual(resolveRoute('#/settings', st, null), { kind: 'settings' });
  });

  for (const [hash, st] of [
    ['#/desk/nope', s], ['#/desk/%E0%A4%A', s], ['#/pane/%E0%A4%A', s], ['#/nope', s], ['#/agentsx', s], ['#settings', s], ['#/', s],
    ['#/desk/gone', state()], ['#/nope', state()],
  ] as const) {
    it(`sends ${hash}${st.orchestrators.length ? '' : ' with no Desk'} to the default Desk, in its place`, () => {
      assert.deepEqual(resolveRoute(hash, st, null), replace('#/desk'));
    });
  }
});

describe('paneRoute', () => {
  const s = state(orch('a', 'p1'), orch('wc o2', 'p2'));
  for (const [what, st, paneId, want] of [
    ["an orchestrator's pane its Desk", s, 'hl:wc o2', '#/desk/wc%20o2'],
    ['any other pane its own route, its id encoded', s, 'w:1/2', '#/pane/w%3A1%2F2'],
    ['a pane its own route before the first State', null, 'p1', '#/pane/p1'],
  ] as const) {
    it(`gives ${what}`, () => assert.equal(paneRoute(st, paneId), want));
  }
});

describe('isOverlay', () => {
  it('is true for a pane (its drawer) and Settings alone', () => {
    for (const h of ['#/pane/p1', '#/settings']) assert.ok(isOverlay(h), h);
    for (const h of ['#/desk/a', '#/settings/x', '']) assert.ok(!isOverlay(h), h);
  });
});

describe('nextOverlayBase', () => {
  it('is the Desk the overlay was opened from', () => {
    assert.equal(nextOverlayBase('#/desk/a', '#/desk'), '#/desk/a');
  });

  it('keeps the base of the overlay it replaced', () => {
    assert.equal(nextOverlayBase('#/pane/p9', '#/desk/b'), '#/desk/b');
    assert.equal(nextOverlayBase('#/settings', '#/desk/a'), '#/desk/a');
  });

  it('is #/desk, the default Desk, after a fresh open or from another screen', () => {
    for (const from of ['#/', '#/nope', '', null]) assert.equal(nextOverlayBase(from, '#/desk/a'), '#/desk', String(from));
  });
});

describe('nextOverlayOverBase', () => {
  it('is true for an overlay opened from the screen under it', () => {
    assert.equal(nextOverlayOverBase('#/desk/a', '#/desk/a', false), true);
  });

  it('keeps the value of the overlay it replaced', () => {
    for (const from of ['#/pane/p9', '#/settings']) {
      for (const prev of [true, false]) assert.equal(nextOverlayOverBase(from, '#/desk/a', prev), prev, `${from} ${prev}`);
    }
  });

  it('is false after a fresh open or from another screen', () => {
    for (const from of ['#/', '', null]) assert.equal(nextOverlayOverBase(from, '#/desk/a', true), false, String(from));
  });
});
