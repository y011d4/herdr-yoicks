import assert from 'node:assert/strict';
import { describe, it } from 'vitest';
import type { AgentStatus, OrchestratorView, PaneNode, WorkspaceNode, WorktreeInfo } from '../types.ts';
import {
  byUrgency,
  dashboardCards,
  deskGroups,
  deskSummary,
  markSeen,
  modelLabel,
  orchestratorStatus,
  type SeenDone,
  shownStatus,
} from './dashboard-group.ts';

function agentPane(
  id: string,
  sinceUnixMs: number,
  status: AgentStatus = 'idle',
  completionSeq: number | null = null,
  stateChangeSeq: number | null = null,
): PaneNode {
  return {
    paneId: id,
    focused: false,
    cwd: null,
    launchCwd: null,
    title: null,
    agent: { name: 'claude', displayName: null, status, sinceUnixMs, completionSeq, stateChangeSeq, herdrName: null },
  };
}
const shell = (id: string): PaneNode => ({
  paneId: id,
  focused: false,
  cwd: null,
  launchCwd: null,
  title: null,
  agent: null,
});

function wsNode(id: string, panes: PaneNode[], worktree: WorktreeInfo | null = null): WorkspaceNode {
  return {
    workspaceId: id,
    label: `${id}-label`,
    cwd: null,
    worktree,
    tabs: [{ tabId: `${id}:t1`, label: 't', panes }],
  };
}
const orch = (name: string, agents: string[], paneId: string | null = null): OrchestratorView => ({
  name,
  label: '',
  color: '',
  paneId,
  agents,
  todos: [],
  headless: {
    status: paneId ? 'idle' : 'stopped',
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
const ids = (cards: { pane: PaneNode }[]): string[] => cards.map((c) => c.pane.paneId);

describe('dashboardCards', () => {
  const ab = [wsNode('A', [agentPane('a1', 100), agentPane('a2', 300)]), wsNode('B', [agentPane('b1', 200)])];

  it('lists agents from every workspace in one list, most recent change first', () => {
    assert.deepEqual(
      dashboardCards(ab).map((c) => [c.pane.paneId, c.workspaceLabel]),
      [
        ['a2', 'A-label'],
        ['b1', 'B-label'],
        ['a1', 'A-label'],
      ],
    );
  });

  it.each([
    [
      ['a1', 'b1'],
      ['b1', 'a1'],
    ],
    [['gone'], []],
    [[], []],
    [null, ['a2', 'b1', 'a1']],
  ])('with scope %j keeps only its panes', (scope, want) => assert.deepEqual(ids(dashboardCards(ab, scope)), want));

  it.each<[string, WorkspaceNode[], string[]]>([
    // sinceUnixMs is the bridge's clock, reset by a restart (i1's the latest): w1 has been working since before it (seq 30),
    // i1/i2 went idle earlier (10, 20)
    [
      "by herdr's state_change_seq before the bridge's clock",
      [
        wsNode('A', [agentPane('i1', 9, 'idle', 10, 10), agentPane('i2', 5, 'idle', 20, 20)]),
        wsNode('B', [agentPane('w1', 5, 'working', null, 30)]),
      ],
      ['w1', 'i2', 'i1'],
    ],
    [
      'first a change whose seq is not fetched yet',
      [wsNode('A', [agentPane('w1', 5, 'working', null, 30), agentPane('n1', 1, 'idle', null, null)])],
      ['n1', 'w1'],
    ],
    [
      'equal times in workspace order',
      [wsNode('A', [agentPane('a1', 5)]), wsNode('B', [agentPane('b1', 5)])],
      ['a1', 'b1'],
    ],
  ])('orders %s', (_, ws, want) => assert.deepEqual(ids(dashboardCards(ws)), want));

  it('skips non-agent panes and numbers agents within their tab', () => {
    const cards = dashboardCards([wsNode('A', [shell('s'), agentPane('a1', 1), agentPane('a2', 2)])]);
    assert.deepEqual(
      cards.map((c) => [c.pane.paneId, c.tabAgentIndex, c.tabAgentCount]),
      [
        ['a2', 2, 2],
        ['a1', 1, 2],
      ],
    );
  });

  it('carries each card its own workspace git context', () => {
    const wt: WorktreeInfo = {
      repoKey: 'k',
      repoName: 'repo',
      repoRoot: '/r',
      checkoutPath: '/r/w',
      isLinkedWorktree: true,
      branch: 'feat/x',
    };
    assert.equal(dashboardCards([wsNode('W', [agentPane('w1', 1)], wt)])[0].branch, 'feat/x');
  });

  it('carries each card its model, by pane id', () => {
    const cards = dashboardCards(
      [wsNode('A', [agentPane('a1', 1), agentPane('a2', 2)])],
      null,
      {},
      { a1: 'claude-opus-5-5' },
    );
    assert.deepEqual(
      cards.map((c) => [c.pane.paneId, c.model]),
      [
        ['a2', null],
        ['a1', 'claude-opus-5-5'],
      ],
    );
  });
});

describe('deskSummary', () => {
  it("lists blocked agents (newest first) and counts the rest, of the Desk's agents only", () => {
    const ws = [
      wsNode('A', [
        agentPane('other', 1, 'working'),
        agentPane('b1', 100, 'blocked'),
        agentPane('b2', 300, 'blocked'),
        agentPane('w1', 1, 'working'),
        agentPane('d1', 1, 'done'),
        agentPane('i1', 1, 'idle'),
        agentPane('u1', 1, 'unknown'),
      ]),
    ];
    const s = deskSummary(dashboardCards(ws, ['b1', 'b2', 'w1', 'd1', 'i1', 'u1']));
    assert.deepEqual(ids(s.blocked), ['b2', 'b1']);
    assert.deepEqual([s.working, s.done, s.idle], [1, 1, 2]);
  });

  it('counts a done agent the phone has opened as idle', () => {
    const ws = [wsNode('A', [agentPane('d1', 10, 'done', 5), agentPane('d2', 10, 'done', 6)])];
    const s = deskSummary(dashboardCards(ws), markSeen({}, ws, 'd1'));
    assert.deepEqual([s.done, s.idle], [1, 1]);
  });
});

describe('byUrgency', () => {
  const ws = [
    wsNode('A', [
      agentPane('i1', 900, 'idle'),
      agentPane('d1', 800, 'done', 5),
      agentPane('w1', 700, 'working'),
      agentPane('u1', 600, 'unknown'),
      agentPane('b1', 500, 'blocked'),
      agentPane('w2', 400, 'working'),
      agentPane('d2', 300, 'done', 6),
      agentPane('b2', 200, 'blocked'),
    ]),
  ];

  it.each([
    [
      'puts blocked, then working, done, idle and unknown, each newest first',
      undefined,
      ['b1', 'b2', 'w1', 'w2', 'd1', 'd2', 'i1', 'u1'],
    ],
    [
      'ranks a done the phone has opened as idle',
      markSeen({}, ws, 'd1'),
      ['b1', 'b2', 'w1', 'w2', 'd2', 'i1', 'd1', 'u1'],
    ],
  ])('%s', (_, seen, want) => assert.deepEqual(ids(byUrgency(dashboardCards(ws), seen)), want));
});

describe('phone-seen done', () => {
  // completionSeq is herdr's completion_seq: which completion this is (stable across bridge restarts)
  const done = (id: string, seq: number | null, since = 1): PaneNode => agentPane(id, since, 'done', seq);
  const ws1 = (...panes: PaneNode[]) => [wsNode('A', panes)];
  const seen = markSeen({}, ws1(done('a1', 10)), 'a1');

  it.each<[string, PaneNode, AgentStatus]>([
    ['the same completion as idle', done('a1', 10), 'idle'],
    ['the same completion after a bridge restart (a new sinceUnixMs) as idle', done('a1', 10, 999), 'idle'],
    ['its next completion as done', done('a1', 20), 'done'],
    ['another pane as done', done('b1', 10), 'done'],
  ])('shows a done pane the phone has opened, then %s', (_, pane, want) => assert.equal(shownStatus(pane, seen), want));

  it.each<[string, PaneNode[]]>([
    ['a pane not done', [agentPane('w', 1, 'idle', 3)]],
    // nothing to tie the view to: it would have to guess which completion
    ['a done pane whose seq is not fetched yet', [done('n', null)]],
  ])('records nothing for %s', (_, panes) => assert.deepEqual(markSeen({}, ws1(...panes), panes[0].paneId), {}));

  it('drops the record of a pane that completed again since it was seen', () => {
    let s: SeenDone = markSeen({}, ws1(done('a1', 10), done('a2', 11)), 'a1');
    s = markSeen(s, ws1(done('a1', 30), done('a2', 11)), 'a2');
    assert.deepEqual(s, { a2: 11 });
  });

  it("keeps a done pane's record while its completionSeq is being refetched (bridge restart)", () => {
    assert.deepEqual(markSeen({ a1: 42 }, ws1(done('a1', null), done('b1', 3)), 'b1'), { a1: 42, b1: 3 });
  });
});

describe('deskGroups', () => {
  const ws = [
    wsNode('A', [agentPane('a1', 100), agentPane('a2', 300)]),
    wsNode('B', [agentPane('b1', 200), agentPane('b2', 50)]),
  ];
  const groups = (o: OrchestratorView[], cards = dashboardCards(ws)): Array<[string | null, string[]]> =>
    deskGroups(cards, o).map((g) => [g.desk?.name ?? null, ids(g.cards)]);

  const all = ['a1', 'b1', 'a2', 'b2'];
  it.each<[string, OrchestratorView[], Array<[string | null, string[]]>]>([
    [
      "puts each orchestrator's account's agents under it, in config order, the list's order within",
      [orch('work', ['b1', 'b2']), orch('personal', ['a1', 'a2'])],
      [
        ['work', ['b1', 'b2']],
        ['personal', ['a2', 'a1']],
      ],
    ],
    [
      'ends with Other (desk null), the agents no orchestrator lists, under one orchestrator',
      [orch('personal', ['a1', 'a2'])],
      [
        ['personal', ['a2', 'a1']],
        [null, ['b1', 'b2']],
      ],
    ],
    [
      'ends with Other (desk null), the agents no orchestrator lists, under none',
      [],
      [[null, ['a2', 'b1', 'a1', 'b2']]],
    ],
    [
      'lists an agent under every orchestrator of its account, as each Desk counts it',
      [orch('o1', all), orch('o2', all)],
      [
        ['o1', ['a2', 'b1', 'a1', 'b2']],
        ['o2', ['a2', 'b1', 'a1', 'b2']],
      ],
    ],
  ])('%s', (_, o, want) => assert.deepEqual(groups(o), want));

  it('leaves Other out when every agent is listed', () =>
    assert.deepEqual(groups([orch('personal', [])], []), [['personal', []]]));
});

describe('orchestratorStatus', () => {
  const o = (paneId: string | null) => orch('p', [], paneId);
  it.each<[string, OrchestratorView, PaneNode | undefined, SeenDone, string]>([
    ['stopped without a pane', o(null), undefined, {}, 'stopped'],
    ['unknown while its pane has no agent', o('x'), shell('x'), {}, 'unknown'],
    ['unknown while its pane is not found', o('x'), undefined, {}, 'unknown'],
    ["its agent's status", o('x'), agentPane('x', 1, 'working'), {}, 'working'],
    ['idle for a done seen', o('x'), agentPane('x', 1, 'done', 4), { x: 4 }, 'idle'],
  ])('is %s', (_, orchestrator, pane, seen, want) => assert.equal(orchestratorStatus(orchestrator, pane, seen), want));
});

describe('modelLabel', () => {
  it.each([
    ['claude-opus-5-5', 'Opus 5.5'],
    ['claude-fable-5', 'Fable 5'],
    ['claude-sonnet-4-20250514', 'Sonnet 4'],
    ['claude-3-5-sonnet-20241022', 'Sonnet 3.5'],
    ['gpt-6.2-sol', 'gpt-6.2-sol'],
    ['claude-', 'claude-'],
  ])('labels %s as %s', (id, want) => assert.equal(modelLabel(id), want));
});
