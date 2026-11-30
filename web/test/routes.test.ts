import { describe, it } from 'vitest';
import assert from 'node:assert/strict';
import { isOverlay, nextOverlayBase, nextOverlayOverBase, paneRoute, resolveRoute } from '../src/routes.ts';
import type { AppState, OrchestratorView } from '../src/types.ts';

/** An orchestrator, running (its pane hl:<name>) when `pane` is given (the tests' old pane ids say which ran), else stopped. */
const orch = (name: string, pane: string | null): OrchestratorView => ({ name, label: '', paneId: pane && `hl:${name}`, agents: [], todos: [],
  headless: { status: pane ? 'idle' : 'stopped', completionSeq: 0, pending: null, usage: null, warnings: [], model: '', activeModel: '', models: [], compact: null } });
const state = (...orchestrators: OrchestratorView[]): AppState => ({
  connected: true, herdr: { version: null, protocol: null }, focused: { workspaceId: null, tabId: null, paneId: null },
  workspaces: [], orchestrators, claudeCheck: null, purposes: {}, models: {}, version: 'dev',
});
const replace = (hash: string) => ({ kind: 'redirect', hash, replace: true });

describe('resolveRoute — the default Desk (a fresh open, and #/desk)', () => {
  const two = state(orch('a', 'p1'), orch('stopped', null), orch('b', 'p2'));

  for (const hash of ['', '#/desk']) {
    it(`${hash || '(empty)'}: the Desk used last, running or not, else the first running one`, () => {
      assert.deepEqual(resolveRoute(hash, two, 'b'), replace('#/desk/b'));
      assert.deepEqual(resolveRoute(hash, two, null), replace('#/desk/a'));
      assert.deepEqual(resolveRoute(hash, two, 'stopped'), replace('#/desk/stopped'));
      assert.deepEqual(resolveRoute(hash, two, 'gone'), replace('#/desk/a'));
      assert.deepEqual(resolveRoute(hash, state(orch('wc o1', 'p1')), null), replace('#/desk/wc%20o1'));
    });

    it(`${hash || '(empty)'}: none running, the first configured (stopped); without any Desk, the screen that says so (no spinner that never ends)`, () => {
      assert.deepEqual(resolveRoute(hash, state(orch('x', null), orch('y', null)), null), replace('#/desk/x'));
      assert.deepEqual(resolveRoute(hash, state(), null), { kind: 'none' });
      assert.deepEqual(resolveRoute(hash, state(), 'gone'), { kind: 'none' });
    });
  }

  it('a Desk that isn’t there goes to #/desk, also with no Desk at all (one hop, then the screen for none)', () => {
    assert.deepEqual(resolveRoute('#/desk/gone', state(), null), replace('#/desk'));
    assert.deepEqual(resolveRoute('#/agents', state(), null), replace('#/desk'));
    assert.deepEqual(resolveRoute('#/settings', state(), null), { kind: 'settings' }); // Settings is in reach without one
  });

  it('waits for the first state: an empty hash and #/desk show a spinner', () => {
    assert.deepEqual(resolveRoute('', null, 'a'), { kind: 'loading' });
    assert.deepEqual(resolveRoute('#/desk', null, 'a'), { kind: 'loading' });
  });
});

describe('resolveRoute — #/desk/<name>', () => {
  const s = state(orch('a', 'p1'), orch('stopped', null), orch('wc o1', 'p3'));

  it('a running orchestrator opens its Desk on its pane', () => {
    assert.deepEqual(resolveRoute('#/desk/a', s, null), { kind: 'desk', name: 'a', paneId: 'hl:a' });
    assert.deepEqual(resolveRoute('#/desk/wc%20o1', s, null), { kind: 'desk', name: 'wc o1', paneId: 'hl:wc o1' });
  });

  it('a stopped orchestrator opens its Desk too, without a pane', () => {
    assert.deepEqual(resolveRoute('#/desk/stopped', s, null), { kind: 'desk', name: 'stopped', paneId: null });
  });

  it('an unknown or broken name goes to the default Desk, in its place (Back past it)', () => {
    for (const hash of ['#/desk/nope', '#/desk/%E0%A4%A']) assert.deepEqual(resolveRoute(hash, s, null), replace('#/desk'), hash);
  });

  it('waits for the first state', () => {
    assert.deepEqual(resolveRoute('#/desk/a', null, null), { kind: 'loading' });
  });
});

describe('resolveRoute — #/pane/<id>', () => {
  const s = state(orch('a', 'p1'));

  it("an orchestrator's pane (hl:<name>) is replaced by its Desk", () => {
    assert.deepEqual(resolveRoute('#/pane/hl%3Aa', s, null), replace('#/desk/a'));
  });

  it('any other pane opens, its id decoded', () => {
    assert.deepEqual(resolveRoute('#/pane/p2', s, null), { kind: 'pane', paneId: 'p2' });
    assert.deepEqual(resolveRoute('#/pane/w%3A1%2F2', s, null), { kind: 'pane', paneId: 'w:1/2' });
    assert.deepEqual(resolveRoute('#/pane/p1', null, null), { kind: 'pane', paneId: 'p1' }); // no state: can't tell
  });
});

describe('resolveRoute — the rest', () => {
  const s = state(orch('a', 'p1'));

  it('a broken or unknown hash goes to the default Desk, in its place', () => {
    for (const hash of ['#/pane/%E0%A4%A', '#/nope', '#/agentsx', '#settings', '#/']) assert.deepEqual(resolveRoute(hash, s, null), replace('#/desk'), hash);
  });

  it("the agents list's old routes: #/agents/<name> its Desk, else the default Desk, in their place", () => {
    assert.deepEqual(resolveRoute('#/agents/a', s, null), replace('#/desk/a'));
    for (const hash of ['#/agents', '#/agents/nope', '#/agents/%E0%A4%A']) assert.deepEqual(resolveRoute(hash, s, null), replace('#/desk'), hash);
    assert.deepEqual(resolveRoute('#/agents/a', null, null), { kind: 'loading' }, 'its Desk once the State says which');
  });

  it('a route from when Desks were Homes: #/home/<name> is #/desk/<name>, #/home is #/desk, in their place', () => {
    assert.deepEqual(resolveRoute('#/home/a', s, null), replace('#/desk/a'));
    assert.deepEqual(resolveRoute('#/home/a', null, null), replace('#/desk/a'), 'before any State too');
    assert.deepEqual(resolveRoute('#/home', s, null), replace('#/desk'));
    assert.deepEqual(resolveRoute('#/homes', s, null), replace('#/desk'), 'nothing else: the default Desk');
  });

  it('settings', () => {
    assert.deepEqual(resolveRoute('#/settings', s, null), { kind: 'settings' });
    assert.deepEqual(resolveRoute('#/settings', null, null), { kind: 'settings' });
  });
});

describe('route helpers', () => {
  const a = orch('a', 'p1');
  const s = state(a, orch('wc o2', 'p2'));

  it("paneRoute: an orchestrator's pane is its Desk", () => {
    assert.equal(paneRoute(s, 'hl:wc o2'), '#/desk/wc%20o2');
    assert.equal(paneRoute(s, 'w:1/2'), '#/pane/w%3A1%2F2');
    assert.equal(paneRoute(null, 'p1'), '#/pane/p1');
  });

  it('isOverlay: a pane (its drawer) and Settings', () => {
    for (const h of ['#/pane/p1', '#/settings']) assert.ok(isOverlay(h), h);
    for (const h of ['#/desk/a', '#/settings/x', '']) assert.ok(!isOverlay(h), h);
  });

  it("nextOverlayBase: a Desk it came from; from an overlay (it replaced) the same; else #/desk, the default Desk", () => {
    assert.equal(nextOverlayBase('#/desk/a', '#/desk'), '#/desk/a');
    assert.equal(nextOverlayBase('#/pane/p9', '#/desk/b'), '#/desk/b');
    assert.equal(nextOverlayBase('#/settings', '#/desk/a'), '#/desk/a');
    for (const from of ['#/', '#/nope', '', null]) assert.equal(nextOverlayBase(from, '#/desk/a'), '#/desk', String(from));
  });

  it('nextOverlayOverBase: opened from the screen under it; from an overlay the same; a fresh open or another screen not', () => {
    assert.equal(nextOverlayOverBase('#/desk/a', '#/desk/a', false), true);
    for (const from of ['#/pane/p9', '#/settings']) {
      assert.equal(nextOverlayOverBase(from, '#/desk/a', true), true, from);
      assert.equal(nextOverlayOverBase(from, '#/desk/a', false), false, from);
    }
    for (const from of ['#/', '', null]) assert.equal(nextOverlayOverBase(from, '#/desk/a', true), false, String(from));
  });
});
