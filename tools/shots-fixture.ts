/**
 * tools/shots-fixture.ts: the made-up data `node tools/e2e.ts shots` serves in place of a bridge, and the few full
 * screens it shoots. Nothing here is real: the screenshots it makes go into public PR comments. The types are the
 * web's own, so `pnpm run check:contract` (tsconfig.contract.json) fails when the State changes under it.
 *
 * A new kind of screen: one line in `scenes` (and the data it needs here). `ready` is a JS expression, true once the
 * screen has drawn what it shows; shots waits for it, then for the fonts, the images and two frames. A new component
 * is no screen: one entry in web/src/shots.tsx's `shots`, drawn alone on this same data.
 */
import type { ActivityEvent, ActivityResponse, AppState, ConfigResponse, ConfigSchedule, InterruptResponse, QuestionResponse, RulesResponse, ScheduleTemplate } from '../web/src/types.ts';
import { quoteLine, type TimelineItem } from '../web/src/transcript.ts';

/** The fixture's "now" (ms); the browser's clock is frozen 30s after it. */
export const T0 = Date.UTC(2026, 0, 15, 9, 0, 0);
// the compaction in personal's chat: its boundary's uuid, which its State's compactions name
const COMPACTED = '5e6f7a8b-9c0d-4e1f-8a2b-3c4d5e6f7a8b';

const repo = '/home/u/src/herdr-yoicks';

type Agent = NonNullable<AppState['workspaces'][number]['tabs'][number]['panes'][number]['agent']>;
const agent = (name: string, status: Agent['status'], extra: Partial<Agent> = {}): Agent => ({ name, displayName: name, status,
  sinceUnixMs: T0 - 4 * 60_000, completionSeq: null, stateChangeSeq: 10, herdrName: null, ...extra });
const pane = (paneId: string, cwd: string, a: Agent | null) => ({ paneId, focused: false, cwd, launchCwd: cwd, title: null, agent: a });
const wt = (checkoutPath: string, branch: string, linked: boolean) =>
  ({ repoKey: `${repo}/.git`, repoName: 'herdr-yoicks', repoRoot: repo, checkoutPath, isLinkedWorktree: linked, branch });
/** T0's day + `days`, at h:m UTC (the browser runs in UTC) */
const at = (days: number, h: number, m = 0) => T0 - (T0 % 86_400_000) + days * 86_400_000 + (h * 60 + m) * 60_000;
const todo = (id: string, text: string, rest: { agent?: string; url?: string; due?: number; note?: string } = {}) =>
  ({ id, text, agent: rest.agent ?? null, url: rest.url ?? null, due: rest.due ?? null, createdAt: T0 - 3_600_000, note: rest.note ?? null, source: null });

export const state: AppState = {
  connected: true,
  herdr: { version: '0.9.5', protocol: 22 },
  focused: { workspaceId: 'w1', tabId: 't1', paneId: 'p1' },
  workspaces: [
    { workspaceId: 'w1', label: 'herdr-yoicks', cwd: repo, worktree: wt(repo, 'main', false), tabs: [
      { tabId: 't1', label: 'review', panes: [pane('p1', repo, agent('claude', 'blocked', { stateChangeSeq: 14, sinceUnixMs: T0 - 40_000, herdrName: 'review' }))] },
      { tabId: 't2', label: 'flaky-test', panes: [pane('p2', repo, agent('claude', 'working',
        { stateChangeSeq: 13, sinceUnixMs: T0 - 90_000, herdrName: 'flaky-test' }))] },
      { tabId: 't3', label: 'docs', panes: [pane('p3', repo, agent('codex', 'done', { stateChangeSeq: 12, completionSeq: 2, sinceUnixMs: T0 - 12 * 60_000 }))] },
    ] },
    { workspaceId: 'w2', label: 'herdr-yoicks-wt-image', cwd: `${repo}-wt-image`, worktree: wt(`${repo}-wt-image`, 'feat/image-paste', true), tabs: [
      { tabId: 't4', label: 'image', panes: [pane('p5', `${repo}-wt-image`, agent('claude', 'idle', { stateChangeSeq: 11, sinceUnixMs: T0 - 2 * 3_600_000 }))] },
    ] },
    // an agent no Desk's account lists (a PC's rail: Other)
    { workspaceId: 'w4', label: 'scratch', cwd: '/home/u/scratch', worktree: null, tabs: [
      { tabId: 't6', label: 'notes', panes: [pane('p6', '/home/u/scratch', agent('codex', 'idle', { stateChangeSeq: 9, sinceUnixMs: T0 - 3 * 3_600_000 }))] },
    ] },
  ],
  orchestrators: [
    { name: 'personal', label: 'personal', paneId: 'hl:personal', agents: ['p1', 'p2', 'p3', 'p5'], headless: {
      status: 'working', completionSeq: 3, model: '', activeModel: 'claude-opus-5-5', models: [], compact: null, compactions: [{ id: COMPACTED, from: 76, to: 4 }], rulesStale: true, queued: 0, pending: null, deferred: [], usage: null, warnings: [],
      // a message sent mid-turn, queued behind the turn running (its transcript doesn't have it yet)
      outbox: [{ id: '0f1e2d3c-4b5a-4968-8776-655443322110', text: 'And add a test for the reconnect race too.', images: 0, at: T0 - 20_000, state: 'queued' }] }, todos: [
      todo('a1b2c3', 'Merge PR #119 (the to-do list, bridge side) once its CI is green and the screens look right on the phone', { agent: 'review', url: 'https://github.com/o/herdr-yoicks/pull/119',
        note: 'The next release waits on it. The review found nothing to fix; only the phone screens are left to look at.' }),
      todo('d4e5f6', 'Rotate the ntfy token on the PC', { due: at(0, 8) }),
      todo('0a0b0c', 'Delete ~/backup.tgz', { due: at(1, 9) }),
    ], schedules: [
      { id: 'summary', enabled: true, nextAt: at(0, 18), last: { at: at(-1, 18), ok: true, text: 'woke its Desk: its instruction' } },
      { id: 'reviews', enabled: true, nextAt: T0 + 60_000, last: { at: T0 - 60_000, ok: false, text: 'its check failed: it exited with 1: gh: not logged in' } },
      { id: 'backup', enabled: false, nextAt: null, last: null },
    ], activity: { last: 14, seen: 9, seenAt: at(0, 8, 35) } }, // its Recent activity: `activity` below
    { name: 'work', label: 'work', paneId: 'hl:work', agents: [], todos: [todo('1a2b3c', 'Approve the deploy of #123 at the PC')], headless: {
      status: 'blocked', completionSeq: 4, model: '', activeModel: 'claude-opus-5-5', models: [], compact: null, compactions: [], rulesStale: false, queued: 0,
      pending: { id: 'q1', questions: [{ question: 'Which PR should go first?', header: 'Order', multiSelect: false,
        options: [{ label: '#112', description: 'the toast scrollbar fix' }, { label: 'PR3', description: 'the agents list' }] },
      { question: 'Which checks should it pass before the merge?', header: 'Checks', multiSelect: true,
        options: [{ label: 'CI', description: 'every job green' }, { label: 'Screenshots', description: 'the changed screens approved' }] },
      { question: 'Deploy right after the merge?', header: 'Deploy', multiSelect: false,
        options: [{ label: 'Yes', description: "once main's run is green" }, { label: 'Later', description: 'with the next one' }] }] },
      deferred: [],
      usage: { fiveHour: { utilization: 0.42, resetsAt: T0 + (2 * 60 + 13) * 60_000 }, sevenDay: { utilization: 0.18, resetsAt: T0 + (3 * 24 + 4) * 3_600_000 }, scoped: null, contextPct: 23, at: T0 - 60_000 },
      warnings: [{ kind: 'canary', message: 'The last Claude Code check failed (mcp_failure)', since: T0 - 3_600_000, actions: [] }], outbox: [] }, schedules: [], activity: { last: 0, seen: 0, seenAt: null } },
    { name: 'side', label: 'side', paneId: null, agents: [], headless: {
      status: 'stopped', completionSeq: 2, model: '', activeModel: '', models: [], compact: null, compactions: [], rulesStale: false, queued: 0, pending: null, deferred: [], usage: null, warnings: [], outbox: [] },
      todos: [todo('4d5e6f', "Run /login in side's pane")], schedules: [], activity: { last: 0, seen: 0, seenAt: null } },
  ],
  claudeCheck: { at: T0 - 3_600_000, version: '2.1.322', ok: true, failed: [] },
  // the workers' (p3, an agent the user runs, has none: its name shows)
  purposes: { p1: 'Review PR #119 before it merges', p2: 'Find why the sidebar test flakes on CI and fix it for good', p5: 'Paste images into the Desk chat' },
  // the Claude agents' (codex never has one: its kind shows)
  models: { p1: 'claude-opus-5-5', p2: 'claude-sonnet-5-5', p5: 'claude-fable-5-2' },
  version: '0.1.0',
  configStale: ['notify_url', 'orchestrators'],
  crit: true,
  critReviews: [],
};

/** personal's schedules (GET /api/config's): one that ran, one whose check fails, one turned off */
const sched = (f: Partial<ConfigSchedule> & Pick<ConfigSchedule, 'id' | 'prompt'>): ConfigSchedule =>
  ({ label: '', enabled: true, at: '', every: 0, days: [], between: null, tz: '', command: '', wakeOn: '', problem: '', ...f });
const schedules = [
  sched({ id: 'summary', label: 'Evening summary', at: '18:00', days: ['mon', 'tue', 'wed', 'thu', 'fri'],
    prompt: 'Summarize what was done today: finished, in progress, waiting on me. Keep it short.' }),
  sched({ id: 'reviews', label: 'Review requests', every: 5, between: ['09:00', '19:00'], days: ['mon', 'tue', 'wed', 'thu', 'fri'], wakeOn: 'new_lines',
    command: "gh search prs user-review-requested:@me --state=open --owner=o --json url --jq '.[].url'", prompt: 'Start a reviewer for each of these PRs. Tell me the findings, three lines per PR.' }),
  sched({ id: 'backup', label: 'Backup check', enabled: false, every: 60, command: 'ls ~/backups | tail -n 1', prompt: 'Tell me when no backup came today.' }),
];

/** The bridge's built-in template (schedule.go's scheduleTemplates), as it fills it for a Desk. */
const todoWatch = (desk: string): ScheduleTemplate[] => [{ key: 'todo-watch', label: 'To-do watch',
  about: "Each hour, a check looks at this Desk's to-do list; a PR merged, closed or no longer ready to merge, or a worker that ended, wakes it (gh on the PC, logged in). The check only reads the list and asks GitHub and herdr; it writes nothing",
  fields: { id: 'todo-watch', label: 'To-do watch', enabled: true, at: '', every: 60, days: [], between: null, tz: '', command: `#!/bin/sh
# yoicks todo-status <desk>, the bridge's own binary:
#  - reads only this Desk's to-do list (its todos.json); writes nothing
#  - asks GitHub once (gh api graphql) about the items' PRs: state, draft,
#    review decision, mergeable, CI of the latest commit
#  - asks herdr whether an item's worker still runs
#  - prints one line only for an item that may be out of date: MERGED,
#    CLOSED or UNREADABLE <PR>, OPEN <PR>: <why>, or ENDED (its worker no
#    longer runs), each ending with the item's id and worker
"$YOICKS_BIN" todo-status ${desk}`,
    wakeOn: 'new_lines', prompt: 'Each line the check found is an item on your to-do list that may be out of date: what changed, then the '
      + 'item\'s id and its worker. A line whose item is no longer on your list was dealt with already: skip it. '
      + 'MERGED: mark its item done and take the next step as for an item I ticked off (a deploy only where your local rules '
      + 'allow one), then clean up its worker. CLOSED: mark its item done, tell me in one line, and ask before cleaning up its '
      + 'worker. OPEN, then why it can\'t be merged now (draft, changes requested, conflicts, CI failing): handle its item as '
      + 'your to-do rules say for a PR that stopped being ready to merge. UNREADABLE: tell me in one line that its PR can\'t be '
      + 'looked up. ENDED: its worker no longer runs; check the item is still current, and edit it or mark it done by your '
      + 'to-do rules. Say nothing about an item that needs no change, and nothing at all when nothing needs me.' } }];

/** GET /api/config: config.json as Settings shows it. */
export const config: ConfigResponse = {
  rev: '3f2a9c0d1b7e4a56', problem: '', restartNeeded: ['notify_url', 'orchestrators'],
  listen: { host: '127.0.0.1', port: 8390, hostFrom: 'default', portFrom: 'default' },
  publicUrl: 'https://pc.example.ts.net', notifyUrl: { origin: 'https://ntfy.example.net' }, canary: true,
  orchestrators: [
    { name: 'personal', label: 'personal', claudeConfigDir: '', codexHome: '', otherEnv: [], problem: '', schedules: schedules, repos: ['/home/u/src/app', '/home/u/src/site', '/home/u/work/clients/o/projects/a-repository-with-a-rather-long-name'], templates: todoWatch('personal') },
    { name: 'work', label: 'Work', claudeConfigDir: '~/.config/claude/work', codexHome: '~/.config/codex/work', otherEnv: [], problem: '', schedules: [], repos: [], templates: todoWatch('work') },
    { name: 'side', label: 'side', claudeConfigDir: '~/.config/claude/side', codexHome: '', otherEnv: ['GH_HOST'], problem: 'its CLAUDE_CONFIG_DIR isn\'t a directory (yet)', schedules: [], repos: [], templates: todoWatch('side') },
  ],
  launchProfiles: [{ name: 'claude', argv: ['claude'], builtin: true }, { name: 'codex', argv: ['codex'], builtin: true }, { name: 'opencode', argv: ['opencode'], builtin: true },
    { name: 'claude-sonnet', argv: ['claude', '--model', 'sonnet'], builtin: false }],
  timezone: 'Asia/Tokyo',
  home: '/home/u',
};

/** A Desk's rules (GET /api/orchestrators/:name/rules): its own local.md and the bundled ones, the same for every Desk. */
export const rules: RulesResponse = {
  local: '# This Desk\n\n- Answer in English, briefly.\n- Take on `herdr-yoicks` and `notes`; anything else, ask first.\n- For quick lookups use the profile `claude-sonnet`.\n\n' +
    '## Deploys\n\nAfter a merge in `herdr-yoicks`, have the worker run `sh scripts/redeploy.sh main` once CI is green.\n',
  rev: '9f86d081884c7d65',
  editable: true,
  builtin: '# Orchestrator rules\n\nYou are an orchestrator. The user talks to you, often from a phone; you hand the work to other coding agents ' +
    '(workers) running in herdr tabs and report back.\n\n## Starting a worker\n\n1. Decide where the work happens (the repository path).\n' +
    '2. Start it with `agent_start` (`name`, `cwd`).\n3. Send the task with `agent_prompt`, and **don\'t wait for it**.\n',
};

type Item = TimelineItem;
const user = (text: string, images?: string[]): Item => ({ kind: 'user', text, ...(images ? { images } : {}), sidechain: false, ts: T0 });
const said = (text: string, sidechain = false): Item => ({ kind: 'assistant', text, sidechain, ts: T0 });
const tool = (id: string, name: string, summary: string, rest: { todos?: Extract<Item, { kind: 'tool_use' }>['todos']; ask?: Extract<Item, { kind: 'tool_use' }>['ask'] } = {}): Item =>
  ({ kind: 'tool_use', id, name, summary, todos: rest.todos ?? null, ask: rest.ask ?? null, sidechain: false, ts: T0 });
const result = (forId: string, text: string, isError = false, truncated = false): Item =>
  ({ kind: 'tool_result', forId, text, truncated, isError, sidechain: false, ts: T0 });
/** `it`, sent `min` minutes before T0 (a Desk shows its time) */
const ago = (min: number, it: Item): Item => ({ ...it, ts: T0 - min * 60_000 });

const PRS_OPEN = 'Started **flaky-test**. Two PRs are open:\n- #108 the token screen\n- #109 the toasts\n\nBoth have green CI.';
const TYPO = 'Merge #19 first.';
/** What a Desk's ■ gives back (POST …/interrupt's `restore`): the message just sent, for its composer again. */
export const restore: InterruptResponse['restore'] = { text: TYPO };
/** By pane id; a pane without one has no transcript (its terminal shows). */
export const transcripts: Record<string, Item[]> = {
  'hl:personal': [
    ago(1500, user('Review the open PRs, and start a worker on the flaky test in herdr-yoicks.')),
    ago(1499, said("I'll look at the open PRs first, then start **flaky-test** in `herdr-yoicks`.")),
    ago(1498, user('[yoicks] started flaky-test (pane p2): the first task was sent')),
    ago(12, said(PRS_OPEN)),
    ago(7, user(TYPO)), // sent with a typo and interrupted (■) as it began to answer, then sent again, right
    ago(7, said('There is no PR #19 in `herdr-yoicks`. The open ones are')),
    ago(7, user('[Request interrupted by user]')),
    ago(5, user(`${quoteLine('you', PRS_OPEN)}\n\nMerge #109 first.`)),
    ago(4, { kind: 'user', text: '[yoicks] compacted', id: COMPACTED, sidechain: false, ts: T0 }), // where its conversation was summarized (its State has the figures)
    ago(2, user('[yoicks] review: working → blocked')),
    user('This is the screenshot.', ['/icons/icon-512.png']),
    // a reply suggesting what to send next (its hidden block: the composer offers them, the chat never shows it)
    said('The toast covers the composer there. I can have **flaky-test** fix it after its PR.\n\n<!-- suggest\nGo ahead\nNot now\n-->'),
  ],
  p1: [
    user('Review the diff of #109 and run the tests.'),
    said("## Review\nThe toast change looks right. I'll run the tests:"),
    tool('u1', 'Bash', 'npm test'),
    result('u1', ' Test Files  27 passed (27)\n      Tests  282 passed (282)'),
    tool('u2', 'Bash', 'go test ./...'),
  ],
  // every kind of item, for the chat's look
  p5: [
    user('Add image paste to the **composer**: see `web/src/image.ts` and https://example.com/spec'),
    { kind: 'thinking', text: 'The user wants paste support. I should check *image.ts* first.', truncated: false, sidechain: false, ts: T0 },
    said("# Plan\n\nI'll do it in **three** steps:\n\n1. Read `image.ts`\n2. Wire the paste\n   - text stays text\n   - images are scaled\n3. Test it\n\n" +
      '> Images over 1 MB are refused.\n\n## Sizes\n\n| kind | limit |\n|---|---:|\n| JPEG | 1 MB |\n| count | 4 |\n\n```ts\nexport const MAX_IMAGES = 4;\n```\n\n' +
      '---\n\n### Notes\n~~old idea~~, see [the docs](https://example.com/docs).'),
    tool('t1', 'Read', 'web/src/image.ts'),
    result('t1', 'export async function toAttachment(file: File) {\n  // scales to JPEG\n}'),
    tool('t2', 'TodoWrite', '', { todos: [{ content: 'Read image.ts', status: 'completed' }, { content: 'Wire the paste', status: 'in_progress' },
      { content: 'Write the tests', status: 'pending' }] }),
    tool('t3', 'Bash', 'npm test -- image'),
    result('t3', 'FAIL test/image.test.ts > scales a PNG\nExpected 1048576, got 2097152', true, true),
    said('The subagent found the scaling bug.', true),
    tool('t4', 'AskUserQuestion', '', { ask: [{ question: 'Which limit should the composer use?', header: 'Limit', multiSelect: false,
      options: [{ label: '1 MB', description: 'as now' }, { label: '2 MB', description: 'for screenshots' }] }] }),
    user('[yoicks] review: working → blocked'),
    said('Waiting for your answer.'),
  ],
  'hl:work': [
    ago(1440, user('Start a worker on the flaky ws test in herdr-yoicks.')),
    tool('a1', 'mcp__yoicks__agent_start', 'flaky-test'),
    ago(1439, result('a1', 'started flaky-test (pane w8H:p1) in /home/u/src/herdr-yoicks; delivered to flaky-test: you are woken when it finishes or stops for an answer')),
    ago(1439, said('Started **flaky-test** on it.')),
    ago(25, user('[yoicks] flaky-test: working → done')),
    ago(24, said('It found the race. I asked it to add a regression test too.')),
    tool('a2', 'mcp__yoicks__agent_prompt', 'flaky-test: Also add a regression test for the reconnect race in ws.test.ts, then open a PR'),
    result('a2', 'delivered to flaky-test: you are woken when it finishes or stops for an answer'),
    tool('a3', 'mcp__yoicks__agent_prompt', 'review: look at the PR again'),
    result('a3', 'not delivered to review: agent_not_found: no agent named review', true),
    user('[yoicks] flaky-test: working → done'),
    tool('a5', 'mcp__yoicks__worktree_remove', '/home/u/src/herdr-yoicks-wt-flaky-ws'),
    result('a5', 'removed /home/u/src/herdr-yoicks-wt-flaky-ws and branch flaky-ws'),
    // one message of two posts (a `---` line between them): two messages in the chat, each about its workers (its hidden
    // thread tag: its summary, or the workers it names, on top)
    said('<!-- thread flaky-test: opened PR #131 with the fix and its test -->\n**flaky-test**: PR #131 is open with the fix and its test; the worker and its worktree are gone.\n\n---\n\n' +
      '<!-- thread flaky-test, review: which PR goes first? -->\n**review**: no agent has that name any more, so nothing looked at the PR again. Which PR should go first?'),
  ],
  // topics at their longest (a slug of 48 characters, workers' names of 32, a summary with a path no line can break), for
  // the shots that check nothing of them goes past its box (shots.tsx's topic-long…)
  'long-topics': [
    ago(30, user('Rewrite the config loader, and redo the settings form.')),
    ago(29, said('<!-- topic config-loader-rewrite-with-every-old-format-test (loader-migration-for-formats-1-4, settings-form-layout-redesign-v2): ' +
      'PR #412 moves /home/u/src/app/internal/config/loader_migration_compatibility_layer_for_every_older_format.go behind a flag, ' +
      'the tests of every older format pass, and the docs page waits for a review -->\nBoth workers are on it.')),
    ago(10, said('<!-- topic settings-form-redesign-and-its-new-screenshots (settings-form-layout-redesign-v2): the new layout is in PR #415 -->\n' +
      'Its screenshots wait for your look.')),
  ],
};

const SHELL = ['\u001b[32m$\u001b[0m npm test', '', ' \u001b[32m✓\u001b[0m test/theme.test.ts (4 tests)', ' \u001b[32m✓\u001b[0m test/token.test.tsx (3 tests)', '',
  ' Test Files  27 passed (27)'].join('\n');
/** A pane's screen as ANSI (GET /api/panes/:id/read and the watch's pushes); the shell's for any other pane. */
export const screen = (paneId: string): string => ({
  // a permission (a shot makes flaky-test, p2, blocked on it)
  p2: ['─'.repeat(60), ' Bash command', ' Build the docs site and check its links', '╌'.repeat(60), ' pnpm --dir site build', '╌'.repeat(60), ' Do you want to proceed?',
    ' \u001b[36m❯ 1. Yes\u001b[0m', '   2. Yes, and always allow pnpm --dir site build in this project', '   3. No', '', ' Esc to cancel · Tab to amend'].join('\n'),
  p1: ['\u001b[1m●\u001b[0m Bash(npm test)', '  ⎿  Test Files  27 passed (27)', '', '────────────────────────────────────────────────', ' ☐ Tests', '',
    'Run the Go tests now as well?', '', '\u001b[36m❯ 1. Yes\u001b[0m', '     Run go test ./... in the repo', '  2. No', '     Skip them for now',
    '  3. Type something.', '', 'Enter to select · ↑/↓ to navigate · Esc to cancel'].join('\n'),
} as Record<string, string>)[paneId] ?? SHELL;

const items = (scope: string) => `document.querySelectorAll(${JSON.stringify(`${scope} #chat-log .chat-item`)}).length > 0`;
/** a PC's sidebar showing personal's blocked review (p1) has read its screen: its question on its row (none on a phone, whose drawer is shut) */
const asked = "(!document.querySelector('#sidebar .agent-row[data-pane-id=\"p1\"]') || !!document.querySelector('#sidebar [data-row-prompt=\"p1\"]'))";
/** the same under review's notice in personal's chat (not under a pane's drawer, which covers the chat and holds its view back before its transcript is in) */
const chatAsked = "!!document.querySelector('#screen [data-chat-prompt=\"review\"]')";
/** a PC's Desk chat collapsing its workers' threads (the topbar's toggle; a page's localStorage starts empty) */
const collapsed = "(localStorage.getItem('herdr_threads_collapsed') === '1' || void document.querySelector('[data-action=\"threads-toggle\"]').click())";
/** its first worker's thread opened beside it from that worker's line, as its "N replies" (or "Open thread") opens it: at
 *  that item (the thread pane's scrollIntoView) */
const threadOpen = "!!document.querySelector('#thread-pane [data-at]')";
const openThread = "void document.querySelector('#screen [data-action=\"thread-replies\"]').click()";
/** A full screen: the app on a route, shot on a phone and on a PC (or at `sizes`, e2e.ts's SIZES ids). `ready` is a JS
 *  expression, true once the screen has drawn what it shows (on its way there it may open an overlay, once). */
export interface Scene { name: string; hash: string; ready: string; sizes?: string[] }

/** The few full screens, each kind once: how the components sit together. Named screen-*, so no component's name is one of theirs. The components themselves are web/src/shots.tsx's,
 *  each alone, so a change to the layout changes these only. */
export const scenes: Scene[] = [
  // a running Desk: its topbar, status bar, chat and composer; a PC's rail and panel beside it
  { name: 'screen-home', hash: '#/desk/personal', ready: `${items('')} && ${asked} && ${chatAsked}` },
  // a Desk with its question open, between its chat and its (locked) composer
  { name: 'screen-question', hash: '#/desk/work', ready: `${items('')} && !!document.querySelector('.ask-opt')` },
  { name: 'screen-stopped', hash: '#/desk/side', ready: "!!document.querySelector('#screen-desk-stopped')" },
  // a pane over the Desk it was opened from: a phone's sheet under the Desk's top; a PC's in the middle, the rail beside
  // it, the Desk and its panel dimmed around it
  { name: 'screen-pane', hash: '#/desk/personal', ready: `${items('#screen')} && (${items('.agent-drawer')} || void (location.hash = '#/pane/p5')) && ${asked}` },
  // Settings over the Desk: a phone's whole screen, a PC's dialog
  { name: 'screen-settings', hash: '#/desk/personal', ready: `${items('#screen')} && (!!document.querySelector('#screen-settings [data-desk-editor]') || void (location.hash = '#/settings')) && ${asked} && ${chatAsked}` },
  // a PC's, in a short window, under the Desk's column taller than it: a worker's thread open beside the collapsed chat,
  // the shell still the window's height (opening one at its item once scrolled the whole shell up)
  { name: 'screen-thread', hash: '#/desk/personal', sizes: ['pc-short'], ready: `${items('#screen')} && ${asked} && ${chatAsked} && ${collapsed} && (${threadOpen} || ${openThread})` },
  // the same thread closed again: no thread open, the chat the whole width, and nothing under the composer
  { name: 'screen-thread-closed', hash: '#/desk/personal', sizes: ['pc-short'], ready: `${items('#screen')} && ${asked} && ${chatAsked} && ${collapsed} &&
    (window.closedOnce || void (${threadOpen} ? (document.getElementById('btn-thread-close').click(), window.closedOnce = true) : ${openThread})) && !document.querySelector('#thread-pane')` },
];

/** A blocked pane's open AskUserQuestion, from its transcript (GET /api/panes/:id/question); none for any other pane (its
 *  screen is read then). review's (p1): its first question is the one its screen shows, then a multiSelect one and one with
 *  previews. */
export const questions: Record<string, QuestionResponse> = {
  p1: { id: 'toolu_01review', questions: [
    { question: 'Run the Go tests now as well?', header: 'Tests', multiSelect: false, options: [
      { label: 'Yes', description: 'Run go test ./... in the repo' }, { label: 'No', description: 'Skip them for now' }] },
    { question: 'What should the review cover besides the diff?', header: 'Checks', multiSelect: true, options: [
      { label: 'Types', description: 'pnpm run check:contract' }, { label: 'Screens', description: "The PR's screenshots, phone and PC" },
      { label: 'Docs', description: 'The pages the change should update' }] },
    { question: 'How should the review comment look?', header: 'Comment', multiSelect: false, options: [
      { label: 'A summary', description: '', preview: '## Review of #109\n- 2 findings\n- tests: 282 passed' },
      { label: 'Inline', description: '', preview: 'web/src/ui/Toasts.tsx:42\n  The toast covers the composer on a phone.\n\nweb/src/notify.ts:18\n  A second toast replaces the first one.' },
      { label: 'Both', description: '', preview: '## Review of #109\n- 2 findings, inline\n- tests: 282 passed' }] },
  ] },
};

const ev = (id: number, when: number, kind: ActivityEvent['kind'], text: string, rest: Partial<ActivityEvent> = {}): ActivityEvent =>
  ({ id, at: when, kind, text, agent: null, url: null, detail: null, due: null, count: 1, since: null, notice: null, toolUse: null, topic: null, ...rest });
const PR119 = 'https://github.com/o/herdr-yoicks/pull/119';
/** A Desk's Recent activity (GET /api/orchestrators/:name/activity), newest first: personal's day, its last look at 08:35
 *  (its State's mark: seen 9); a row whose notice its chat has takes it there. The other Desks have none yet. */
export const activity: Record<string, ActivityResponse> = {
  personal: { more: false, events: [
    ev(14, at(0, 8, 58), 'worker_status', 'blocked', { agent: 'review', notice: '[yoicks] review: working → blocked' }),
    ev(13, at(0, 8, 55), 'schedule_quiet', 'Review requests', { count: 3, since: at(0, 8, 25) }),
    ev(12, at(0, 8, 50), 'todo_added', 'Merge PR #119 once its CI is green', { agent: 'review', url: PR119 }),
    ev(11, at(0, 8, 49), 'report', 'opened PR #119: the to-do list, bridge side', { agent: 'review', url: PR119 }),
    ev(10, at(0, 8, 40), 'worker_status', 'done', { agent: 'flaky-test', notice: '[yoicks] flaky-test: working → done' }),
    ev(9, at(0, 8, 31), 'deployed', 'Cq7xT0bA', { detail: 'v0.4.0' }),
    ev(8, at(0, 8, 20), 'schedule_woke', 'Review requests', { detail: 'its check found 1 new line' }),
    ev(7, at(0, 8, 5), 'todo_done', 'Rotate the ntfy token on the PC'),
    ev(6, at(0, 7, 55), 'todo_snoozed', 'Delete ~/backup.tgz', { due: at(1, 9) }),
    ev(5, at(0, 7, 40), 'question_answered', 'Which PR goes first?', { detail: '#119' }),
    ev(4, at(0, 7, 35), 'question_asked', 'Which PR goes first?'),
    ev(3, at(0, 7, 30), 'worker_started', 'Find why the sidebar test flakes on CI', { agent: 'flaky-test' }),
    ev(2, at(-1, 18), 'schedule_woke', 'Evening summary', { detail: 'its instruction' }),
    ev(1, at(-1, 17, 23), 'deployed', 'B4kQ9x2a', { detail: 'v0.3.9' }),
  ] },
};
