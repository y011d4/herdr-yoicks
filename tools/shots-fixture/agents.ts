/** The fixture's agents: herdr's workspaces and their panes, what each worker is for, its model, and the panes' screens. */
import type { AppState } from '../../web/src/types.ts';
import { T0 } from './time.ts';

export const repo = '/home/u/src/herdr-yoicks';

type Agent = NonNullable<AppState['workspaces'][number]['tabs'][number]['panes'][number]['agent']>;
const agent = (name: string, status: Agent['status'], extra: Partial<Agent> = {}): Agent => ({
  name,
  displayName: name,
  status,
  sinceUnixMs: T0 - 4 * 60_000,
  completionSeq: null,
  stateChangeSeq: 10,
  herdrName: null,
  ...extra,
});
const pane = (paneId: string, cwd: string, a: Agent | null) => ({
  paneId,
  focused: false,
  cwd,
  launchCwd: cwd,
  title: null,
  agent: a,
});
const wt = (checkoutPath: string, branch: string, linked: boolean) => ({
  repoKey: `${repo}/.git`,
  repoName: 'herdr-yoicks',
  repoRoot: repo,
  checkoutPath,
  isLinkedWorktree: linked,
  branch,
});

export const workspaces: AppState['workspaces'] = [
  {
    workspaceId: 'w1',
    label: 'herdr-yoicks',
    cwd: repo,
    worktree: wt(repo, 'main', false),
    tabs: [
      {
        tabId: 't1',
        label: 'review',
        panes: [
          pane(
            'p1',
            repo,
            agent('claude', 'blocked', { stateChangeSeq: 14, sinceUnixMs: T0 - 40_000, herdrName: 'review' }),
          ),
        ],
      },
      {
        tabId: 't2',
        label: 'flaky-test',
        panes: [
          pane(
            'p2',
            repo,
            agent('claude', 'working', { stateChangeSeq: 13, sinceUnixMs: T0 - 90_000, herdrName: 'flaky-test' }),
          ),
        ],
      },
      {
        tabId: 't3',
        label: 'docs',
        panes: [
          pane(
            'p3',
            repo,
            agent('codex', 'done', { stateChangeSeq: 12, completionSeq: 2, sinceUnixMs: T0 - 12 * 60_000 }),
          ),
        ],
      },
    ],
  },
  {
    workspaceId: 'w2',
    label: 'herdr-yoicks-wt-image',
    cwd: `${repo}-wt-image`,
    worktree: wt(`${repo}-wt-image`, 'feat/image-paste', true),
    tabs: [
      {
        tabId: 't4',
        label: 'image',
        panes: [
          pane(
            'p5',
            `${repo}-wt-image`,
            agent('claude', 'idle', { stateChangeSeq: 11, sinceUnixMs: T0 - 2 * 3_600_000 }),
          ),
        ],
      },
    ],
  },
  // an agent no Desk's account lists (a PC's rail: Other)
  {
    workspaceId: 'w4',
    label: 'scratch',
    cwd: '/home/u/scratch',
    worktree: null,
    tabs: [
      {
        tabId: 't6',
        label: 'notes',
        panes: [
          pane('p6', '/home/u/scratch', agent('codex', 'idle', { stateChangeSeq: 9, sinceUnixMs: T0 - 3 * 3_600_000 })),
        ],
      },
    ],
  },
];

// the workers' (p3, an agent the user runs, has none: its name shows)
export const purposes: AppState['purposes'] = {
  p1: 'Review PR #119 before it merges',
  p2: 'Find why the sidebar test flakes on CI and fix it for good',
  p5: 'Paste images into the Desk chat',
};
// the Claude agents' (codex never has one: its kind shows)
export const models: AppState['models'] = { p1: 'claude-opus-5-5', p2: 'claude-sonnet-5-5', p5: 'claude-fable-5-2' };

const SHELL = [
  '\u001b[32m$\u001b[0m npm test',
  '',
  ' \u001b[32m✓\u001b[0m test/theme.test.ts (4 tests)',
  ' \u001b[32m✓\u001b[0m test/token.test.tsx (3 tests)',
  '',
  ' Test Files  27 passed (27)',
].join('\n');
/** A pane's screen as ANSI (GET /api/panes/:id/read and the watch's pushes); the shell's for any other pane. */
export const screen = (paneId: string): string =>
  (
    ({
      // a permission (a shot makes flaky-test, p2, blocked on it)
      p2: [
        '─'.repeat(60),
        ' Bash command',
        ' Build the docs site and check its links',
        '╌'.repeat(60),
        ' pnpm --dir site build',
        '╌'.repeat(60),
        ' Do you want to proceed?',
        ' \u001b[36m❯ 1. Yes\u001b[0m',
        '   2. Yes, and always allow pnpm --dir site build in this project',
        '   3. No',
        '',
        ' Esc to cancel · Tab to amend',
      ].join('\n'),
      p1: [
        '\u001b[1m●\u001b[0m Bash(npm test)',
        '  ⎿  Test Files  27 passed (27)',
        '',
        '────────────────────────────────────────────────',
        ' ☐ Tests',
        '',
        'Run the Go tests now as well?',
        '',
        '\u001b[36m❯ 1. Yes\u001b[0m',
        '     Run go test ./... in the repo',
        '  2. No',
        '     Skip them for now',
        '  3. Type something.',
        '',
        'Enter to select · ↑/↓ to navigate · Esc to cancel',
      ].join('\n'),
    }) as Record<string, string>
  )[paneId] ?? SHELL;
