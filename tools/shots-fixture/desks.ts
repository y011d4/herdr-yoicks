/**
 * tools/shots-fixture/: the made-up data `node tools/e2e/main.ts shots` serves in place of a bridge (desks.ts: the State, the
 * config and the rules; agents.ts, todos.ts, questions.ts, chat.ts, activity.ts and pages.ts the rest), and the few full screens it
 * shoots (scenes.ts). Nothing here is real: the screenshots it makes go into public PR comments. The types are the web's
 * own, so `pnpm run check:contract` (tsconfig.contract.json) fails when the State changes under it.
 *
 * Every component shot (web/src/shots/) is drawn on this data, made smaller where it shows one thing (a to-do
 * item's menu draws a list of that item alone), so a change to one kind of thing changes the few shots that show it.
 */
import type { AppState, ConfigResponse, ConfigSchedule, RulesResponse, ScheduleTemplate } from '../../web/src/types.ts';
import { models, purposes, workspaces } from './agents.ts';
import { COMPACTED } from './chat.ts';
import { deskQuestion } from './questions.ts';
import { at, T0 } from './time.ts';
import { todos } from './todos.ts';

export const state: AppState = {
  connected: true,
  herdr: { version: '0.9.5', protocol: 22 },
  focused: { workspaceId: 'w1', tabId: 't1', paneId: 'p1' },
  workspaces,
  orchestrators: [
    {
      name: 'personal',
      label: 'personal',
      color: 'cyan',
      paneId: 'hl:personal',
      agents: ['p1', 'p2', 'p3', 'p5'],
      headless: {
        status: 'working',
        completionSeq: 3,
        model: '',
        activeModel: 'claude-opus-5-5',
        models: [],
        compact: null,
        compactions: [{ id: COMPACTED, from: 76, to: 4, auto: false }],
        rulesStale: true,
        queued: 0,
        pending: null,
        deferred: [],
        usage: null,
        warnings: [],
        // a message sent mid-turn, queued behind the turn running (its transcript doesn't have it yet)
        outbox: [
          {
            id: '0f1e2d3c-4b5a-4968-8776-655443322110',
            text: 'And add a test for the reconnect race too.',
            images: 0,
            at: T0 - 20_000,
            state: 'queued',
          },
        ],
      },
      todos: todos.personal,
      schedules: [
        {
          id: 'summary',
          enabled: true,
          nextAt: at(0, 18),
          last: { at: at(-1, 18), ok: true, text: 'woke its Desk: its instruction' },
        },
        {
          id: 'reviews',
          enabled: true,
          nextAt: T0 + 60_000,
          last: { at: T0 - 60_000, ok: false, text: 'its check failed: it exited with 1: gh: not logged in' },
        },
        { id: 'backup', enabled: false, nextAt: null, last: null },
      ],
      activity: { last: 14, seen: 9, seenAt: at(0, 8, 35) },
      pages: 0,
    }, // its activity log: activity.ts
    {
      name: 'work',
      label: 'work',
      color: 'orange',
      paneId: 'hl:work',
      agents: [],
      todos: todos.work,
      headless: {
        status: 'blocked',
        completionSeq: 4,
        model: '',
        activeModel: 'claude-opus-5-5',
        models: [],
        compact: null,
        compactions: [],
        rulesStale: false,
        queued: 0,
        pending: deskQuestion,
        deferred: [],
        usage: {
          fiveHour: { utilization: 0.42, resetsAt: T0 + (2 * 60 + 13) * 60_000 },
          sevenDay: { utilization: 0.18, resetsAt: T0 + (3 * 24 + 4) * 3_600_000 },
          scoped: null,
          contextPct: 23,
          at: T0 - 60_000,
        },
        warnings: [
          {
            kind: 'canary',
            message: 'The last Claude Code check failed (mcp_failure)',
            since: T0 - 3_600_000,
            actions: [],
          },
        ],
        outbox: [],
      },
      schedules: [],
      activity: { last: 2, seen: 1, seenAt: T0 - 20 * 60_000 },
      pages: 0,
    }, // activity.ts: review's news is new
    {
      name: 'side',
      label: 'side',
      color: '',
      paneId: null,
      agents: [],
      headless: {
        status: 'stopped',
        completionSeq: 2,
        model: '',
        activeModel: '',
        models: [],
        compact: null,
        compactions: [],
        rulesStale: false,
        queued: 0,
        pending: null,
        deferred: [],
        usage: null,
        warnings: [],
        outbox: [],
      },
      todos: todos.side,
      schedules: [],
      activity: { last: 0, seen: 0, seenAt: null },
      pages: 0,
    },
  ],
  claudeCheck: { at: T0 - 3_600_000, version: '2.1.322', ok: true, failed: [] },
  purposes,
  models,
  version: '0.1.0',
  configStale: ['notify_url', 'orchestrators'],
  crit: true,
  critReviews: [],
};

/** personal's schedules (GET /api/config's): one that ran, one whose check fails, one turned off whose command waits for
 *  approval */
const sched = (f: Partial<ConfigSchedule> & Pick<ConfigSchedule, 'id' | 'prompt'>): ConfigSchedule => ({
  label: '',
  enabled: true,
  at: '',
  every: 0,
  days: [],
  between: null,
  tz: '',
  command: '',
  wakeOn: '',
  problem: '',
  ...f,
});
const schedules = [
  sched({
    id: 'summary',
    label: 'Evening summary',
    at: '18:00',
    days: ['mon', 'tue', 'wed', 'thu', 'fri'],
    prompt: 'Summarize what was done today: finished, in progress, waiting on me. Keep it short.',
  }),
  sched({
    id: 'reviews',
    label: 'Review requests',
    every: 5,
    between: ['09:00', '19:00'],
    days: ['mon', 'tue', 'wed', 'thu', 'fri'],
    wakeOn: 'new_lines',
    command: "gh search prs user-review-requested:@me --state=open --owner=o --json url --jq '.[].url'",
    prompt: 'Start a reviewer for each of these PRs. Tell me the findings, three lines per PR.',
  }),
  // its command set by its Desk, waiting for the user's approval (the hash made up)
  sched({
    id: 'backup',
    label: 'Backup check',
    enabled: false,
    every: 60,
    command: 'ls ~/backups | tail -n 1',
    prompt: 'Tell me when no backup came today.',
    pending: '5e1f'.repeat(16),
  }),
];

/** The bridge's built-in template (internal/schedule's Templates), as it fills it for a Desk. */
const todoWatch = (desk: string): ScheduleTemplate[] => [
  {
    key: 'todo-watch',
    label: 'To-do watch',
    about:
      "Each hour, a check looks at this Desk's to-do list; a PR merged, closed or no longer ready to merge, or a worker that ended, wakes it (gh on the PC, logged in). The check only reads the list and asks GitHub and herdr; it writes nothing",
    fields: {
      id: 'todo-watch',
      label: 'To-do watch',
      enabled: true,
      at: '',
      every: 60,
      days: [],
      between: null,
      tz: '',
      command: `#!/bin/sh
# yoicks todo-status <desk>, the bridge's own binary:
#  - reads only this Desk's to-do list (its todos.json); writes nothing
#  - asks GitHub once (gh api graphql) about the items' PRs: state, draft,
#    review decision, mergeable, CI of the latest commit
#  - asks herdr whether an item's worker still runs
#  - prints one line only for an item that may be out of date: MERGED,
#    CLOSED or UNREADABLE <PR>, OPEN <PR>: <why>, or ENDED (its worker no
#    longer runs), each ending with the item's id and worker
"$YOICKS_BIN" todo-status ${desk}`,
      wakeOn: 'new_lines',
      prompt:
        'Each line the check found is an item on your to-do list that may be out of date: what changed, then the ' +
        "item's id and its worker. A line whose item is no longer on your list was dealt with already: skip it. " +
        'MERGED: mark its item done and take the next step as for an item I ticked off (a deploy only where your local rules ' +
        'allow one), then clean up its worker. CLOSED: mark its item done, tell me in one line, and ask before cleaning up its ' +
        "worker. OPEN, then why it can't be merged now (draft, changes requested, conflicts, CI failing): handle its item as " +
        "your to-do rules say for a PR that stopped being ready to merge. UNREADABLE: tell me in one line that its PR can't be " +
        'looked up. ENDED: its worker no longer runs; check the item is still current, and edit it or mark it done by your ' +
        'to-do rules. Say nothing about an item that needs no change, and nothing at all when nothing needs me.',
    },
  },
];

/** GET /api/config: config.json as Settings shows it. */
export const config: ConfigResponse = {
  rev: '3f2a9c0d1b7e4a56',
  problem: '',
  restartNeeded: ['notify_url', 'orchestrators'],
  listen: { host: '127.0.0.1', port: 8390, hostFrom: 'default', portFrom: 'default' },
  publicUrl: 'https://pc.example.ts.net',
  notifyUrl: { origin: 'https://ntfy.example.net' },
  canary: true,
  orchestrators: [
    {
      name: 'personal',
      label: 'personal',
      color: 'cyan',
      claudeConfigDir: '',
      codexHome: '',
      otherEnv: [],
      problem: '',
      schedules: schedules,
      repos: [
        '/home/u/src/app',
        '/home/u/src/site',
        '/home/u/work/clients/o/projects/a-repository-with-a-rather-long-name',
      ],
      autoCompact: 150_000,
      templates: todoWatch('personal'),
    },
    {
      name: 'work',
      label: 'Work',
      color: 'orange',
      claudeConfigDir: '~/.config/claude/work',
      codexHome: '~/.config/codex/work',
      otherEnv: [],
      problem: '',
      schedules: [],
      repos: [],
      autoCompact: 0,
      templates: todoWatch('work'),
    },
    {
      name: 'side',
      label: 'side',
      color: '',
      claudeConfigDir: '~/.config/claude/side',
      codexHome: '',
      otherEnv: ['GH_HOST'],
      problem: "its CLAUDE_CONFIG_DIR isn't a directory (yet)",
      schedules: [],
      repos: [],
      autoCompact: 150_000,
      templates: todoWatch('side'),
    },
  ],
  launchProfiles: [
    { name: 'claude', argv: ['claude'], builtin: true },
    { name: 'codex', argv: ['codex'], builtin: true },
    { name: 'opencode', argv: ['opencode'], builtin: true },
    { name: 'claude-sonnet', argv: ['claude', '--model', 'sonnet'], builtin: false },
  ],
  timezone: 'Asia/Tokyo',
  home: '/home/u',
};

/** A Desk's rules (GET /api/orchestrators/:name/rules): its own local.md and the bundled ones, the same for every Desk. */
export const rules: RulesResponse = {
  local:
    '# This Desk\n\n- Answer in English, briefly.\n- Take on `herdr-yoicks` and `notes`; anything else, ask first.\n- For quick lookups use the profile `claude-sonnet`.\n\n' +
    '## Deploys\n\nAfter a merge in `herdr-yoicks`, have the worker run `sh scripts/redeploy.sh main` once CI is green.\n',
  rev: '9f86d081884c7d65',
  editable: true,
  builtin:
    '# Orchestrator rules\n\nYou are an orchestrator. The user talks to you, often from a phone; you hand the work to other coding agents ' +
    '(workers) running in herdr tabs and report back.\n\n## Starting a worker\n\n1. Decide where the work happens (the repository path).\n' +
    "2. Start it with `agent_start` (`name`, `cwd`).\n3. Send the task with `agent_prompt`, and **don't wait for it**.\n",
};
