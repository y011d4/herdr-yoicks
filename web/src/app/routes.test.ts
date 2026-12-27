import assert from 'node:assert/strict';
import { describe, it } from 'vitest';
import type { AppState, OrchestratorView } from '../types.ts';
import { isOverlay, nextOverlayBase, nextOverlayOverBase, paneRoute, resolveRoute } from './routes.ts';

/** An orchestrator, running (its pane hl:<name>) when `pane` is given, else stopped. */
const orch = (name: string, pane: string | null): OrchestratorView => ({
  name,
  label: '',
  color: '',
  paneId: pane && `hl:${name}`,
  agents: [],
  todos: [],
  headless: {
    status: pane ? 'idle' : 'stopped',
    completionSeq: 0,
    pending: null,
    deferred: [],
    usage: null,
    warnings: [],
    model: '',
    activeModel: '',
    models: [],
    compact: null,
    compactions: [],
    rulesStale: false,
    queued: 0,
    outbox: [],
  },
  schedules: [],
  activity: { last: 0, seen: 0, seenAt: null },
  pages: 0,
});
const state = (...orchestrators: OrchestratorView[]): AppState => ({
  connected: true,
  herdr: { version: null, protocol: null },
  focused: { workspaceId: null, tabId: null, paneId: null },
  workspaces: [],
  orchestrators,
  claudeCheck: null,
  purposes: {},
  models: {},
  version: 'dev',
  configStale: [],
  crit: false,
  critReviews: [],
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
    it(`${hash || '(empty)'} waits for the first State`, () =>
      assert.deepEqual(resolveRoute(hash, null, 'a'), { kind: 'loading' }));
  }

  const s = state(orch('a', 'p1'), orch('stopped', null), orch('wc o1', 'p3'));
  it.each([
    ["a running orchestrator's Desk on its pane", '#/desk/a', { kind: 'desk', name: 'a', paneId: 'hl:a' }],
    ['a Desk by its decoded name', '#/desk/wc%20o1', { kind: 'desk', name: 'wc o1', paneId: 'hl:wc o1' }],
    ["a stopped orchestrator's Desk without a pane", '#/desk/stopped', { kind: 'desk', name: 'stopped', paneId: null }],
    ["an orchestrator's pane (hl:<name>) as its Desk, in its place", '#/pane/hl%3Aa', replace('#/desk/a')],
    ['any other pane', '#/pane/p2', { kind: 'pane', paneId: 'p2' }],
    ['a pane by its decoded id', '#/pane/w%3A1%2F2', { kind: 'pane', paneId: 'w:1/2' }],
  ] as const)('opens %s', (_, hash, want) => assert.deepEqual(resolveRoute(hash, s, null), want));

  it('opens a pane before the first State', () =>
    assert.deepEqual(resolveRoute('#/pane/p1', null, null), { kind: 'pane', paneId: 'p1' }));

  it.each([
    ['a State', s],
    ['no State', null],
    ['no Desk', state()],
  ])('opens Settings with %s', (_, st) => assert.deepEqual(resolveRoute('#/settings', st, null), { kind: 'settings' }));

  for (const [hash, st] of [
    ['#/desk/nope', s],
    ['#/desk/%E0%A4%A', s],
    ['#/pane/%E0%A4%A', s],
    ['#/nope', s],
    ['#/agentsx', s],
    ['#settings', s],
    ['#/', s],
    ['#/desk/gone', state()],
    ['#/nope', state()],
  ] as const) {
    it(`sends ${hash}${st.orchestrators.length ? '' : ' with no Desk'} to the default Desk, in its place`, () =>
      assert.deepEqual(resolveRoute(hash, st, null), replace('#/desk')));
  }
});

describe('paneRoute', () => {
  const s = state(orch('a', 'p1'), orch('wc o2', 'p2'));
  it.each([
    ["an orchestrator's pane its Desk", s, 'hl:wc o2', '#/desk/wc%20o2'],
    ['any other pane its own route, its id encoded', s, 'w:1/2', '#/pane/w%3A1%2F2'],
    ['a pane its own route before the first State', null, 'p1', '#/pane/p1'],
  ] as const)('gives %s', (_, st, paneId, want) => assert.equal(paneRoute(st, paneId), want));
});

describe('isOverlay', () => {
  it.each([
    ['#/pane/p1', true],
    ['#/settings', true],
    ['#/desk/a', false],
    ['#/settings/x', false],
    ['', false],
  ])('is true for a pane (its drawer) and Settings alone: %j, %s', (h, want) => assert.equal(isOverlay(h), want));
});

describe('nextOverlayBase', () => {
  it.each([
    ['is the Desk the overlay was opened from', '#/desk/a', '#/desk', '#/desk/a'],
    ['keeps the base of the pane it replaced', '#/pane/p9', '#/desk/b', '#/desk/b'],
    ['keeps the base of Settings it replaced', '#/settings', '#/desk/a', '#/desk/a'],
  ])('%s', (_, from, base, want) => assert.equal(nextOverlayBase(from, base), want));

  it.each(['#/', '#/nope', '', null])(
    'is #/desk, the default Desk, after a fresh open or from another screen (%j)',
    (from) => assert.equal(nextOverlayBase(from, '#/desk/a'), '#/desk'),
  );
});

describe('nextOverlayOverBase', () => {
  it('is true for an overlay opened from the screen under it', () =>
    assert.equal(nextOverlayOverBase('#/desk/a', '#/desk/a', false), true));

  it.each([
    ['#/pane/p9', true],
    ['#/pane/p9', false],
    ['#/settings', true],
    ['#/settings', false],
  ])('keeps the value of the overlay it replaced: %s, %s', (from, prev) =>
    assert.equal(nextOverlayOverBase(from, '#/desk/a', prev), prev),
  );

  it.each(['#/', '', null])('is false after a fresh open or from another screen (%j)', (from) =>
    assert.equal(nextOverlayOverBase(from, '#/desk/a', true), false),
  );
});
