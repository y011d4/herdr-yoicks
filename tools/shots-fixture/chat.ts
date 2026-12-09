/** The transcripts the chats read, by pane id (GET /api/panes/:id/transcript): two Desks' conversations, two panes'. */
import type { InterruptResponse } from '../../web/src/types.ts';
import { quoteLine } from '../../web/src/transcript/quotes.ts';
import type { TimelineItem } from '../../web/src/transcript.ts';
import { T0 } from './time.ts';

/** the compaction in personal's chat: its boundary's uuid, which its State's compactions name */
export const COMPACTED = '5e6f7a8b-9c0d-4e1f-8a2b-3c4d5e6f7a8b';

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
  // the shots that check nothing of them goes past its box (shots/topics.tsx's topic-long…)
  'long-topics': [
    ago(30, user('Rewrite the config loader, and redo the settings form.')),
    ago(29, said('<!-- topic config-loader-rewrite-with-every-old-format-test (loader-migration-for-formats-1-4, settings-form-layout-redesign-v2): ' +
      'PR #412 moves /home/u/src/app/internal/config/loader_migration_compatibility_layer_for_every_older_format.go behind a flag, ' +
      'the tests of every older format pass, and the docs page waits for a review -->\nBoth workers are on it.')),
    ago(10, said('<!-- topic settings-form-redesign-and-its-new-screenshots (settings-form-layout-redesign-v2): the new layout is in PR #415 -->\n' +
      'Its screenshots wait for your look.')),
  ],
};
