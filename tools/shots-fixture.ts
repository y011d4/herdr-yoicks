/**
 * tools/shots-fixture.ts: the made-up data `node tools/e2e.ts shots` serves in place of a bridge, and the
 * screens and components it shoots. Nothing here is real: the screenshots it makes go into public PR comments. The
 * types are the web's own, so `npm run check:contract` (tsconfig.contract.json) fails when the State changes under it.
 *
 * A new screen: one line in `scenes` (and the data it needs here). `ready` is a JS expression, true once the
 * screen has drawn what it shows; shots waits for it, then for the fonts, the images and two frames. A new component:
 * a part of the scene that shows it (`el`: the element, by the hooks the tests use; a new hook is a data-* attribute).
 */
import type { AppState, ConfigResponse, InterruptResponse, RulesResponse } from '../web/src/types.ts';
import { quoteLine, type TimelineItem } from '../web/src/transcript.ts';

/** The fixture's "now" (ms); the browser's clock is frozen 30s after it. */
export const T0 = Date.UTC(2026, 0, 15, 9, 0, 0);

const repo = '/home/u/src/herdr-yoicks';

type Agent = NonNullable<AppState['workspaces'][number]['tabs'][number]['panes'][number]['agent']>;
const agent = (name: string, status: Agent['status'], extra: Partial<Agent> = {}): Agent => ({ name, displayName: name, status,
  sinceUnixMs: T0 - 4 * 60_000, completionSeq: null, stateChangeSeq: 10, herdrName: null, ...extra });
const pane = (paneId: string, cwd: string, a: Agent | null) => ({ paneId, focused: false, cwd, launchCwd: cwd, title: null, agent: a });
const wt = (checkoutPath: string, branch: string, linked: boolean) =>
  ({ repoKey: `${repo}/.git`, repoName: 'herdr-yoicks', repoRoot: repo, checkoutPath, isLinkedWorktree: linked, branch });
/** T0's day + `days`, at h:m UTC (the browser runs in UTC) */
const at = (days: number, h: number, m = 0) => T0 - (T0 % 86_400_000) + days * 86_400_000 + (h * 60 + m) * 60_000;
const todo = (id: string, text: string, rest: { agent?: string; url?: string; due?: number } = {}) =>
  ({ id, text, agent: rest.agent ?? null, url: rest.url ?? null, due: rest.due ?? null, createdAt: T0 - 3_600_000 });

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
    // an agent no Home's account lists (a PC's rail: Other)
    { workspaceId: 'w4', label: 'scratch', cwd: '/home/u/scratch', worktree: null, tabs: [
      { tabId: 't6', label: 'notes', panes: [pane('p6', '/home/u/scratch', agent('codex', 'idle', { stateChangeSeq: 9, sinceUnixMs: T0 - 3 * 3_600_000 }))] },
    ] },
  ],
  orchestrators: [
    { name: 'personal', label: 'personal', paneId: 'hl:personal', agents: ['p1', 'p2', 'p3', 'p5'], headless: {
      status: 'working', completionSeq: 3, model: '', activeModel: 'claude-opus-5-5', models: [], compact: null, rulesStale: true, pending: null, deferred: [], usage: null, warnings: [] }, todos: [
      todo('a1b2c3', 'Merge PR #119 (the to-do list, bridge side) once its CI is green and the screens look right on the phone', { agent: 'review', url: 'https://example.com/pull/119' }),
      todo('d4e5f6', 'Rotate the ntfy token on the PC', { due: at(0, 8) }),
      todo('0a0b0c', 'Delete ~/backup.tgz', { due: at(1, 9) }),
    ] },
    { name: 'work', label: 'work', paneId: 'hl:work', agents: [], todos: [todo('1a2b3c', 'Approve the deploy of #123 at the PC')], headless: {
      status: 'blocked', completionSeq: 4, model: '', activeModel: 'claude-opus-5-5', models: [], compact: null, rulesStale: false,
      pending: { id: 'q1', questions: [{ question: 'Which PR should go first?', header: 'Order', multiSelect: false,
        options: [{ label: '#112', description: 'the toast scrollbar fix' }, { label: 'PR3', description: 'the agents list' }] },
      { question: 'Which checks should it pass before the merge?', header: 'Checks', multiSelect: true,
        options: [{ label: 'CI', description: 'every job green' }, { label: 'Screenshots', description: 'the changed screens approved' }] },
      { question: 'Deploy right after the merge?', header: 'Deploy', multiSelect: false,
        options: [{ label: 'Yes', description: "once main's run is green" }, { label: 'Later', description: 'with the next one' }] }] },
      deferred: [],
      usage: { fiveHour: { utilization: 0.42, resetsAt: T0 + (2 * 60 + 13) * 60_000 }, sevenDay: { utilization: 0.18, resetsAt: T0 + (3 * 24 + 4) * 3_600_000 }, fable: null, contextPct: 23, at: T0 - 60_000 },
      warnings: [{ kind: 'canary', message: 'The last Claude Code check failed (mcp_failure)', since: T0 - 3_600_000, actions: [] }] } },
    { name: 'side', label: 'side', paneId: null, agents: [], headless: {
      status: 'stopped', completionSeq: 2, model: '', activeModel: '', models: [], compact: null, rulesStale: false, pending: null, deferred: [], usage: null, warnings: [] },
      todos: [todo('4d5e6f', "Run /login in side's pane")] },
  ],
  claudeCheck: { at: T0 - 3_600_000, version: '2.1.322', ok: true, failed: [] },
  // the workers' (p3, an agent the user runs, has none: its name shows)
  purposes: { p1: 'Review PR #119 before it merges', p2: 'Find why the sidebar test flakes on CI and fix it for good', p5: 'Paste images into the Home chat' },
  version: '0.1.0',
  configStale: ['pr_watch', 'orchestrators'],
};

/** GET /api/config: config.json as Settings shows it. */
export const config: ConfigResponse = {
  rev: '3f2a9c0d1b7e4a56', problem: '', restartNeeded: ['pr_watch', 'orchestrators'],
  listen: { host: '127.0.0.1', port: 8390, hostFrom: 'default', portFrom: 'default' },
  publicUrl: 'https://pc.example.ts.net', notifyUrl: { origin: 'https://ntfy.example.net' }, prWatch: true, canary: true,
  orchestrators: [
    { name: 'personal', label: 'personal', claudeConfigDir: '', codexHome: '', otherEnv: [], problem: '' },
    { name: 'work', label: 'Work', claudeConfigDir: '~/.config/claude/work', codexHome: '~/.config/codex/work', otherEnv: [], problem: '' },
    { name: 'side', label: 'side', claudeConfigDir: '~/.config/claude/side', codexHome: '', otherEnv: ['GH_HOST'], problem: 'its CLAUDE_CONFIG_DIR isn\'t a directory (yet)' },
  ],
  launchProfiles: [{ name: 'claude', argv: ['claude'], builtin: true }, { name: 'codex', argv: ['codex'], builtin: true }, { name: 'opencode', argv: ['opencode'], builtin: true },
    { name: 'claude-sonnet', argv: ['claude', '--model', 'sonnet'], builtin: false }],
};

/** A Home's rules (GET /api/orchestrators/:name/rules): its own local.md and the bundled ones, the same for every Home. */
export const rules: RulesResponse = {
  local: '# This Home\n\n- Answer in English, briefly.\n- Take on `herdr-yoicks` and `notes`; anything else, ask first.\n- For quick lookups use the profile `claude-sonnet`.\n\n' +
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
/** `it`, sent `min` minutes before T0 (a Home shows its time) */
const ago = (min: number, it: Item): Item => ({ ...it, ts: T0 - min * 60_000 });

const PRS_OPEN = 'Started **flaky-test**. Two PRs are open:\n- #108 the token screen\n- #109 the toasts\n\nBoth have green CI.';
const TYPO = 'Merge #19 first.';
/** What a Home's ■ gives back (POST …/interrupt's `restore`): the message just sent, for its composer again. */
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
    ago(2, user('[yoicks] review: working → blocked')),
    user('This is the screenshot.', ['/icons/icon-512.png']),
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
    // one message of two posts (a `---` line between them): two messages in the chat
    said('**flaky-test**: PR #131 is open with the fix and its test; the worker and its worktree are gone.\n\n---\n\n' +
      '**review**: no agent has that name any more, so nothing looked at the PR again. Which PR should go first?'),
  ],
};

const SHELL = ['\u001b[32m$\u001b[0m npm test', '', ' \u001b[32m✓\u001b[0m test/theme.test.ts (4 tests)', ' \u001b[32m✓\u001b[0m test/token.test.tsx (3 tests)', '',
  ' Test Files  27 passed (27)'].join('\n');
/** A pane's screen as ANSI (GET /api/panes/:id/read and the watch's pushes); the shell's for any other pane. */
export const screen = (paneId: string): string => ({
  p1: ['\u001b[1m●\u001b[0m Bash(npm test)', '  ⎿  Test Files  27 passed (27)', '', '────────────────────────────────────────────────', ' ☐ Tests', '',
    'Run the Go tests now as well?', '', '\u001b[36m❯ 1. Yes\u001b[0m', '     Run go test ./... in the repo', '  2. No', '     Skip them for now',
    '  3. Type something.', '', 'Enter to select · ↑/↓ to navigate · Esc to cancel'].join('\n'),
} as Record<string, string>)[paneId] ?? SHELL;

/** The most a question's steps get: AskUserQuestion's four questions, each header at its twelve characters, full-width. */
const LONG = ['マージする順番を決めたい', 'マージの前に通すチェック', 'デプロイを行うタイミング', 'リリースノートに書く内容'];
const choice = (question: string, header: string, a: string, b: string, multiSelect = false) =>
  ({ question, header, multiSelect, options: [{ label: a, description: '' }, { label: b, description: '' }] });
/** `state` with that for the work Home's question. */
const long: AppState = { ...state, orchestrators: state.orchestrators.map((o) => (o.name !== 'work' ? o : { ...o, headless: { ...o.headless!, pending: { id: 'q2', questions: [
    choice('どの PR を先にマージしますか?', LONG[0], '#112', 'PR3'), choice('マージの前に何を通しますか?', LONG[1], 'CI', 'スクリーンショット', true),
    choice('いつデプロイしますか?', LONG[2], 'すぐに', 'あとで'), choice('リリースノートに何を書きますか?', LONG[3], '変更点のみ', '背景も')] } } })) };

/** A component cut out of its scene's screen: `el` is a JS expression, the element (null: not ready). */
export interface Part { name: string; el: string; sizes?: Array<'phone' | 'pc'> }
/** `screen: false` shoots only its parts (one full screen per kind of screen is enough): give such a scene a part for
 *  whatever it shows that no other shot has. `state`: the State it is shot on, when not `state` (what a tap can't
 *  bring about here: the stand-in's writes change nothing). */
/** `narrow`: also shot at 320px, the narrowest phone. */
export interface Scene { name: string; hash: string; ready: string; token?: false; screen?: false; parts?: Part[]; state?: AppState; narrow?: true }

/** `state` with the work Home's question put off (its Answer later): nothing open, so its composer is free. */
const putOff: AppState = { ...state, orchestrators: state.orchestrators.map((o) => (o.name !== 'work' ? o
  : { ...o, headless: { ...o.headless!, status: 'idle' as const, pending: null, deferred: [o.headless!.pending!] } })) };
/** A first open of the app: nothing configured, so the bridge's one Home, `default`, which has never run; no agents yet. */
const firstRun: AppState = { ...state, workspaces: [], purposes: {}, configStale: [], orchestrators: [{ name: 'default', label: '', paneId: null, agents: [], todos: [],
  headless: { ...state.orchestrators.find((o) => o.name === 'side')!.headless, completionSeq: 0 } }] };
/** …and a State with no Home at all (no bridge sends one today: the screen that stands in for a spinner). */
const noHomes: AppState = { ...firstRun, orchestrators: [] };
const items = (scope: string) => `document.querySelectorAll(${JSON.stringify(`${scope} #chat-log .chat-item`)}).length > 0`;
const q = (sel: string) => `document.querySelector(${JSON.stringify(sel)})`;
/** a Home's question panel shows the question with this header */
const asks = (header: string) => `!!document.querySelector('#headless-prompt .chat-prompt-head')?.textContent.includes(${JSON.stringify(header)})`;
/** the chat item (in the drawer) holding the first `sel` */
const item = (sel: string) => `${q(`.agent-drawer ${sel}`)}?.closest('.chat-item')`;
/** a Settings section by its title */
const section = (title: string) => `[...document.querySelectorAll('.settings-section')].find((e) => e.firstElementChild?.textContent === ${JSON.stringify(title)})`;
/** true once a Home's Rules sheet has its local.md in the editor; until then it opens the Home's ⋮, then taps Rules…
 *  (once each: nothing more once the sheet is there) */
const RULES_OPEN = `!!document.querySelector('#rules-input')?.value || void (document.querySelector('.rules-sheet')
  || (document.querySelector('#hm-rules') ?? document.querySelector('#btn-home-menu[aria-expanded=false]'))?.click())`;
/** the same for a Home's settings: true once its sheet has its fields; until then its ⋮, then Home settings… */
const HOME_SETTINGS_OPEN = `!!document.querySelector('.home-sheet [data-home-editor]') || void (document.querySelector('.home-sheet')
  || (document.querySelector('#hm-settings') ?? document.querySelector('#btn-home-menu[aria-expanded=false]'))?.click())`;
/** Each one is shot on a phone and on a PC: its screen (unless `screen: false`), then each part, so a diff names the
 *  component that changed, and the screen shows how they sit together. */
export const scenes: Scene[] = [
  { name: 'home', hash: '#/home/personal', ready: items(''), parts: [
    { name: 'topbar-home', el: q('#topbar') },
    { name: 'home-status', el: q('#home-status'), sizes: ['phone'] }, // a PC's has none: the topbar is the Home's header
    { name: 'chat-notice', el: q('#chat-log .chat-notice') },
    { name: 'chat-interrupted', el: q('#chat-log .chat-user[data-cut]') }, // the message ■ cut short (and gave back): "interrupted" after its time
    { name: 'chat-cut-off', el: q('#chat-log .chat-assistant[data-cut]') }, // what it had said in reply by then
    { name: 'composer', el: q('.input-bar') },
    { name: 'home-panel', el: q('#home-panel'), sizes: ['pc'] }, // a PC's, beside it: what waits there, its agents
    { name: 'sidebar-home', el: q('.sidebar-home[data-home="personal"]'), sizes: ['pc'] },
    { name: 'sidebar-other', el: q('#sidebar .sidebar-other'), sizes: ['pc'] }, // the rail's agents no Home's account lists
  ] },
  // an agent row's menu, open: a click on flaky-test's row (once: then it's aria-expanded), on a PC in the Home's panel (Open in
  // herdr, Show here, Ask, Stop), on a phone in its agents popover (the ready check taps the counts first: Open, Ask, Stop)
  { name: 'home-agent-menu', hash: '#/home/personal', ready: `${items('')} && (!!document.querySelector('[data-agent-more="p2"]')
    || void (innerWidth < 1024 && document.querySelector('[data-action=agents][aria-expanded=false]')?.click(),
      document.querySelector('[data-agent-menu="p2"][aria-expanded=false]')?.click()))`, parts: [
    { name: 'agent-menu', el: q('[data-agent-more="p2"]') },
  ] },
  // its Needs you popover: the ready check taps the button (once: then it's aria-expanded) until the list shows; a phone's
  // only (a PC's sidebar has what it lists)
  { name: 'home-needs', hash: '#/home/personal', ready: `innerWidth >= 1024 || ${items('')} && (!!document.querySelector('[data-needs-list] .home-todo')
    || void document.querySelector('[data-action=needs][aria-expanded=false]')?.click())`, screen: false, parts: [
    { name: 'needs-popover', el: q('[data-needs-list]'), sizes: ['phone'] },
  ] },
  // a to-do item's menu, open: on a phone in Needs you (the ready check taps it, then the item: once each, then they're
  // aria-expanded), on a PC in the sidebar (its first item is the sidebar's)
  { name: 'home-todo-menu', hash: '#/home/personal', ready: `${items('')} && (!!document.querySelector('[data-todo-menu]')
    || void (innerWidth < 1024 && document.querySelector('[data-action=needs][aria-expanded=false]')?.click(),
      document.querySelector('.home-todo[aria-expanded=false]')?.click()))`, parts: [
    { name: 'todo-menu', el: q('[data-todo-menu]') },
  ] },
  // the same item's Snooze… panel, under it: the ready check opens the menu as above, then taps Snooze…
  { name: 'home-todo-snooze', hash: '#/home/personal', ready: `${items('')} && (!!document.querySelector('[data-snooze]')
    || void (innerWidth < 1024 && document.querySelector('[data-action=needs][aria-expanded=false]')?.click(),
      ((s) => s ? s.click() : document.querySelector('.home-todo[aria-expanded=false]')?.click())(document.querySelector('[data-todo-menu] [data-action=todo-snooze]'))))`, parts: [
    { name: 'todo-snooze', el: q('[data-snooze]') },
  ] },
  // its agents' popover, from its counts: the ready check taps them (once: then they're aria-expanded) until the rows show;
  // a phone's only, as Needs you
  { name: 'home-agents', hash: '#/home/personal', ready: `innerWidth >= 1024 || ${items('')} && (!!document.querySelector('[data-agents-list] .agent-row')
    || void document.querySelector('[data-action=agents][aria-expanded=false]')?.click())`, screen: false, parts: [
    { name: 'agents-popover', el: q('[data-agents-list]'), sizes: ['phone'] },
  ] },
  // a reply in its chat, and a Reply on a message: the ready check taps one's ↩ (then takes the focus off: no caret),
  // then focuses the reply's own ↩, as a keyboard does (on a PC it shows, in its bubble's corner; on a phone it is sr-only)
  { name: 'home-reply', hash: '#/home/personal', ready: `${items('')} && (document.querySelector('#composer-quote')
    ? (document.querySelector('#chat-log .chat-quote-ref')?.closest('.chat-item')?.querySelector('.chat-reply')?.focus(), !!document.activeElement?.matches('.chat-reply'))
    : void (document.querySelector('#chat-log .chat-assistant .chat-reply')?.click(), document.activeElement?.blur()))`, screen: false, parts: [
    { name: 'chat-reply', el: `${q('#chat-log .chat-quote-ref')}?.closest('.chat-item')` },
    { name: 'composer-quote', el: q('.input-bar') },
  ] },
  // ■ on its "doing now" line: the message just sent is back in its composer. The ready check taps ■ (once), then
  // takes the focus off the field (no caret)
  { name: 'home-interrupt', hash: '#/home/personal', ready: `${items('')} && (document.querySelector('#pane-input')?.value
    ? (document.activeElement?.blur(), true)
    : void (window.shotInterrupted ||= !!(document.querySelector('#btn-home-interrupt')?.click(), document.querySelector('#btn-home-interrupt'))))`, screen: false, parts: [
    { name: 'composer-restored', el: q('.input-bar') },
  ] },
  { name: 'home-headless', hash: '#/home/work', ready: `${items('')} && !!document.querySelector('.ask-opt')`, screen: false, parts: [
    { name: 'home-status-headless', el: q('#home-status') }, // a PC's: its warnings alone
    { name: 'topbar-home-headless', el: q('#topbar'), sizes: ['pc'] }, // its header: name, status, usage, ⋮
    { name: 'headless-prompt', el: q('#headless-prompt') },
    { name: 'composer-locked', el: q('.input-bar') }, // its question open: no message from here (the panel's Chat about this has its own field)
  ] },
  // its second question, the first answered: the ready check taps the first one's first option (once: then the second shows)
  { name: 'home-headless-step', hash: '#/home/work', ready: `${items('')} && (${asks('Checks')}
    || void (${asks('Order')} && document.querySelector('#headless-prompt .ask-opt')?.click()))`, parts: [
    { name: 'headless-prompt-step', el: q('#headless-prompt') },
  ] },
  // and back on the first, its answer as it was given: the ready check then taps Back (once: then the first shows, an option pressed)
  { name: 'home-headless-back', hash: '#/home/work', ready: `${items('')} && (${asks('Order')} && !!document.querySelector('#headless-prompt .ask-opt[aria-pressed=true]')
    || void (${asks('Checks')} ? document.querySelector('#headless-prompt-back') : document.querySelector('#headless-prompt .ask-opt'))?.click())`, screen: false, parts: [
    { name: 'headless-prompt-back', el: q('#headless-prompt') },
  ] },
  // its Chat about this open: the field of its own under it, the composer below still locked. The ready check taps the
  // option (once: then it's aria-pressed), then takes the focus off the field (no caret)
  { name: 'home-headless-chat', hash: '#/home/work', ready: `${items('')} && (document.querySelector('#headless-prompt-chat-text')
    ? (document.activeElement?.blur(), true) : void document.querySelector('#headless-prompt-chat[aria-pressed=false]')?.click())`, parts: [
    { name: 'headless-prompt-chat', el: q('#headless-prompt') },
  ] },
  // the most its steps get, on the second question (the first answered: the ready check taps its first option, once), also
  // at 320px: every step in the row, and the header on show in full
  { name: 'home-headless-long', hash: '#/home/work', state: long, narrow: true, ready: `${items('')} && (${asks(LONG[1])}
    || void (${asks(LONG[0])} && document.querySelector('#headless-prompt .ask-opt')?.click()))`, screen: false, parts: [
    { name: 'headless-prompt-long', el: q('#headless-prompt') },
  ] },
  // its question minimized, the chat in view: the ready check taps Minimize (once: then the bar shows)
  { name: 'home-headless-minimized', hash: '#/home/work', ready: `${items('')} && (!!document.querySelector('#headless-prompt[data-minimized]')
    || void document.querySelector('#headless-prompt-minimize')?.click())`, parts: [
    { name: 'headless-prompt-minimized', el: q('#headless-prompt') },
  ] },
  // its question put off (Answer later): a line above the composer, which is free again (the screen shows it); it still counts in Needs you
  { name: 'home-headless-later', hash: '#/home/work', state: putOff, ready: `${items('')} && !!document.querySelector('[data-deferred][data-minimized]')`, parts: [
    { name: 'headless-later-line', el: q('[data-deferred]') },
    { name: 'home-panel-later', el: q('#home-panel'), sizes: ['pc'] },
  ] },
  // …and tapped: the same panel, its answers going as a message, Dismiss in place of Chat about this and Answer later
  { name: 'home-headless-later-open', hash: '#/home/work', state: putOff, ready: `${items('')} && (!!document.querySelector('[data-deferred] .ask-opt')
    || void document.querySelector('[data-deferred] [data-action=question-expand]')?.click())`, screen: false, parts: [
    { name: 'headless-later-open', el: q('[data-deferred]') },
  ] },
  // its usage's popover, when each limit resets: the ready check taps the figures (once: then they're aria-expanded)
  { name: 'home-usage', hash: '#/home/work', ready: `${items('')} && (!!document.querySelector('[data-usage-resets] [data-limit]')
    || void document.querySelector('[data-action=usage][aria-expanded=false]')?.click())`, screen: false, parts: [
    { name: 'usage-popover', el: q('[data-usage-resets]') },
  ] },
  // its ⋮, open (the ready check taps it once: then it's aria-expanded): Rules…, marked while its child hasn't read them
  { name: 'home-menu', hash: '#/home/personal', ready: `${items('')} && (!!document.querySelector('#hm-rules')
    || void document.querySelector('#btn-home-menu[aria-expanded=false]')?.click())`, screen: false, parts: [
    { name: 'home-menu', el: `${q('#hm-rules')}?.closest('[data-menu-dropdown]')`, sizes: ['phone'] }, // the same menu on a PC
  ] },
  // its Rules sheet, from that menu (the ready check opens the menu, then taps Rules…, until local.md is in the editor)
  // (its two files are two tabs: the user's local.md, on show, with Edit / Preview and Save inside it)
  { name: 'home-rules', hash: '#/home/personal', ready: `${items('')} && (${RULES_OPEN})`, parts: [
    { name: 'rules-files', el: q('#rules-files [role=tablist]') },
    { name: 'rules-bar', el: `${q('#rules-view')}?.parentElement` },
    { name: 'rules-stale', el: q('#rules-stale') },
    { name: 'rules-note', el: q('#rules-note') },
  ] },
  // …its preview, and the other file, the bundled rules (the ready check picks the tab once the editor has the text)
  { name: 'home-rules-preview', hash: '#/home/personal', ready: `${items('')} && (${RULES_OPEN}) && (!!document.querySelector('#rules-preview')
    || void document.querySelector('#rules-view input[value=preview]')?.click())`, screen: false, parts: [
    { name: 'rules-preview', el: q('#rules-preview'), sizes: ['phone'] },
  ] },
  { name: 'home-rules-builtin', hash: '#/home/personal', ready: `${items('')} && (${RULES_OPEN}) && (!!document.querySelector('#rules-builtin')
    || void document.querySelector('#rules-files-tab-builtin')?.click())`, screen: false, parts: [
    { name: 'rules-builtin', el: q('.rules-sheet') }, // the whole sheet: the other tab picked, nothing to edit or save in it
  ] },
  { name: 'home-stopped', hash: '#/home/side', ready: "!!document.querySelector('#screen-home-stopped')", screen: false, parts: [
    { name: 'home-status-stopped', el: q('#home-status'), sizes: ['phone'] },
    { name: 'topbar-home-stopped', el: q('#topbar'), sizes: ['phone'] }, // its switcher scrolled to it, the start faded
    { name: 'home-stopped-text', el: `${q('#btn-home-start')}?.previousElementSibling` },
    { name: 'home-start', el: q('#btn-home-start') },
  ] },
  // a first open: the one Home there is, never run, says what a Home is; "+" for one more after it (a phone's switcher,
  // a PC's rail)
  { name: 'home-first', hash: '#/home/default', state: firstRun, ready: "!!document.querySelector('#screen-home-stopped #home-what')" },
  // no Home at all: what one is, and Add a Home; Settings in reach
  { name: 'no-homes', hash: '#/home', state: noHomes, ready: "!!document.querySelector('#screen-no-homes')" },
  { name: 'pane-chat', hash: '#/pane/p5', ready: items('.agent-drawer'), parts: [
    { name: 'drawer-head', el: q('.agent-drawer .agent-drawer-head') },
    { name: 'chat-user', el: item('.chat-user') },
    { name: 'chat-thinking', el: item('.chat-thinking') },
    { name: 'chat-markdown', el: item('.chat-assistant .chat-md') },
    { name: 'chat-tool', el: item('.chat-tool') },
    { name: 'chat-result-error', el: item('.chat-result-error') },
    { name: 'chat-todos', el: item('.chat-todos') },
    { name: 'chat-ask', el: item('.chat-ask') },
  ] },
  { name: 'pane-question', hash: '#/pane/p1', ready: `${items('.agent-drawer')} && !!document.querySelector('.agent-drawer .ask-opt')`, screen: false, parts: [
    { name: 'chat-prompt', el: q('.agent-drawer #chat-prompt') },
  ] },
  { name: 'pane-terminal', hash: '#/pane/p3', ready: "!!document.querySelector('.agent-drawer #term-live')?.textContent?.trim()", screen: false, parts: [
    { name: 'terminal', el: q('.agent-drawer #term-live') },
    { name: 'quick-keys', el: q('.agent-drawer #quickkey-row') },
  ] },
  // a pane over the Home it was opened from (the ready check opens it once the Home's chat is there): a phone's sheet
  // under the Home's top; a PC's in the middle, the rail beside it, the Home and its panel dimmed around it
  { name: 'pane-over-home', hash: '#/home/personal', ready: `${items('#screen')} && (${items('.agent-drawer')} || void (location.hash = '#/pane/p5'))` },
  { name: 'settings', hash: '#/settings', ready: "!!document.querySelector('#screen-settings #config-note')", parts: [
    { name: 'settings-notifications', el: section('Notifications') },
    { name: 'settings-connection', el: section('Connection') },
    { name: 'settings-account', el: section('Account') },
    { name: 'settings-config-stale', el: q('#config-stale') }, // what config.json has that the bridge hasn't taken up, and its restart

    { name: 'settings-bridge', el: section('Bridge') },
    { name: 'settings-profiles', el: section('Launch profiles') },
  ] },
  // the public URL's field, under its row (the ready check taps its Edit once)
  { name: 'settings-public-url', hash: '#/settings', ready: `!!document.querySelector('#public-url-editor') || void document.querySelector('#btn-public-url')?.click()`,
    screen: false, parts: [
      { name: 'settings-public-url', el: q('#public-url-editor') },
    ] },
  // a Home's own settings, from its ⋮ (side: stopped, with another env variable and an account directory that isn't there):
  // its sheet over its Home, the banner for what waits on a restart at its top
  { name: 'home-settings', hash: '#/home/side', ready: `!!document.querySelector('#screen-home-stopped') && (${HOME_SETTINGS_OPEN})`, parts: [
    { name: 'home-settings-form', el: q('.home-sheet .settings-section') },
  ] },
  // …its env's other variables, by name alone, one's Replace tapped once: the field for its new value
  { name: 'home-env', hash: '#/home/side', ready: `!!document.querySelector('#screen-home-stopped') && (${HOME_SETTINGS_OPEN})
    && (!!document.querySelector('[data-env-editor]') || void document.querySelector('[data-env-var] [data-action=env-replace]')?.click())`, screen: false, parts: [
    { name: 'home-env', el: q('.home-sheet [data-env]') },
  ] },
  // …and one more Home: the "+" after the Homes (a PC's rail, a phone's switcher), tapped once
  { name: 'home-add', hash: '#/home/personal', ready: `${items('')} && (!!document.querySelector('.home-sheet [data-home-editor=""]')
    || void (document.querySelector('.home-sheet') || document.querySelector('#btn-home-add'))?.click())`, screen: false, parts: [
    { name: 'home-add', el: q('.home-sheet') },
  ] },
  { name: 'token', hash: '', ready: "!!document.querySelector('#token-input')", token: false, parts: [
    { name: 'token-form', el: q('#token-form') },
  ] },
];
