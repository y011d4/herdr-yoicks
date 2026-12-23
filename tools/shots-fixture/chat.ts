/** The transcripts the chats read, by pane id (GET /api/panes/:id/transcript): two Desks' conversations, two panes'. */

import { quoteLine } from '../../web/src/transcript/quotes.ts';
import type { TimelineItem } from '../../web/src/transcript.ts';
import type { InterruptResponse } from '../../web/src/types.ts';
import { T0 } from './time.ts';

/** the compaction in personal's chat: its boundary's uuid, which its State's compactions name */
export const COMPACTED = '5e6f7a8b-9c0d-4e1f-8a2b-3c4d5e6f7a8b';

type Item = TimelineItem;
const user = (text: string, images?: string[]): Item => ({
  kind: 'user',
  text,
  ...(images ? { images } : {}),
  sidechain: false,
  ts: T0,
});
const said = (text: string, sidechain = false): Item => ({ kind: 'assistant', text, sidechain, ts: T0 });
const tool = (
  id: string,
  name: string,
  summary: string,
  rest: { todos?: Extract<Item, { kind: 'tool_use' }>['todos']; ask?: Extract<Item, { kind: 'tool_use' }>['ask'] } = {},
): Item => ({
  kind: 'tool_use',
  id,
  name,
  summary,
  todos: rest.todos ?? null,
  ask: rest.ask ?? null,
  sidechain: false,
  ts: T0,
});
const result = (forId: string, text: string, isError = false, truncated = false): Item => ({
  kind: 'tool_result',
  forId,
  text,
  truncated,
  isError,
  sidechain: false,
  ts: T0,
});
/** `it`, sent `min` minutes before T0 (a Desk shows its time) */
const ago = (min: number, it: Item): Item => ({ ...it, ts: T0 - min * 60_000 });

const PRS_OPEN =
  'Started **flaky-test**. Two PRs are open:\n- #108 the token screen\n- #109 the toasts\n\nBoth have green CI.';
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
    said(
      'The toast covers the composer there. I can have **flaky-test** fix it after its PR.\n\n<!-- suggest\nGo ahead\nNot now\n-->',
    ),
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
    {
      kind: 'thinking',
      text: 'The user wants paste support. I should check *image.ts* first.',
      truncated: false,
      sidechain: false,
      ts: T0,
    },
    said(
      "# Plan\n\nI'll do it in **three** steps:\n\n1. Read `image.ts`\n2. Wire the paste\n   - text stays text\n   - images are scaled\n3. Test it\n\n" +
        '> Images over 1 MB are refused.\n\n## Sizes\n\n| kind | limit |\n|---|---:|\n| JPEG | 1 MB |\n| count | 4 |\n\n```ts\nexport const MAX_IMAGES = 4;\n```\n\n' +
        '---\n\n### Notes\n~~old idea~~, see [the docs](https://example.com/docs).',
    ),
    tool('t1', 'Read', 'web/src/image.ts'),
    result('t1', 'export async function toAttachment(file: File) {\n  // scales to JPEG\n}'),
    tool('t2', 'TodoWrite', '', {
      todos: [
        { content: 'Read image.ts', status: 'completed' },
        { content: 'Wire the paste', status: 'in_progress' },
        { content: 'Write the tests', status: 'pending' },
      ],
    }),
    tool('t3', 'Bash', 'npm test -- image'),
    result('t3', 'FAIL test/image.test.ts > scales a PNG\nExpected 1048576, got 2097152', true, true),
    said('The subagent found the scaling bug.', true),
    tool('t4', 'AskUserQuestion', '', {
      ask: [
        {
          question: 'Which limit should the composer use?',
          header: 'Limit',
          multiSelect: false,
          options: [
            { label: '1 MB', description: 'as now' },
            { label: '2 MB', description: 'for screenshots' },
          ],
        },
      ],
    }),
    user('[yoicks] review: working → blocked'),
    said('Waiting for your answer.'),
  ],
  'hl:work': [
    ago(1440, user('Start a worker on the flaky ws test in herdr-yoicks.')),
    tool('a1', 'mcp__yoicks__agent_start', 'flaky-test'),
    ago(
      1439,
      result(
        'a1',
        'started flaky-test (pane w8H:p1) in /home/u/src/herdr-yoicks; delivered to flaky-test: you are woken when it finishes or stops for an answer',
      ),
    ),
    ago(1439, said('Started **flaky-test** on it.')),
    ago(25, user('[yoicks] flaky-test: working → done')),
    ago(24, said('It found the race. I asked it to add a regression test too.')),
    tool(
      'a2',
      'mcp__yoicks__agent_prompt',
      'flaky-test: Also add a regression test for the reconnect race in ws.test.ts, then open a PR',
    ),
    result('a2', 'delivered to flaky-test: you are woken when it finishes or stops for an answer'),
    tool('a3', 'mcp__yoicks__agent_prompt', 'review: look at the PR again'),
    result('a3', 'not delivered to review: agent_not_found: no agent named review', true),
    user('[yoicks] flaky-test: working → done'),
    tool('a5', 'mcp__yoicks__worktree_remove', '/home/u/src/herdr-yoicks-wt-flaky-ws'),
    result('a5', 'removed /home/u/src/herdr-yoicks-wt-flaky-ws and branch flaky-ws'),
    // one message of two posts (a `---` line between them): two messages in the chat, each about its workers (its hidden
    // thread tag: its summary, or the workers it names, on top)
    said(
      '<!-- thread flaky-test: opened PR #131 with the fix and its test -->\n**flaky-test**: PR #131 is open with the fix and its test; the worker and its worktree are gone.\n\n---\n\n' +
        '<!-- thread flaky-test, review: which PR goes first? -->\n**review**: no agent has that name any more, so nothing looked at the PR again. Which PR should go first?',
    ),
  ],
  // a morning of five topics interleaved, one talk in none between them (shots/topics.tsx's chat-topics: a run of one topic
  // under its bar and name, each its own color)
  'topics-interleaved': [
    ago(180, user('Morning. Pick up the flaky sidebar test, and start the dark mode toggle in site.')),
    ago(
      179,
      said(
        '<!-- topic sidebar-flake (flaky-test): looking for why the sidebar test fails one run in ten -->\nStarted **flaky-test** on it in `herdr-yoicks`.\n\n---\n\n' +
          '<!-- topic dark-mode (theme-toggle): a toggle in the header, the choice kept per device -->\nStarted **theme-toggle** in `site`.',
      ),
    ),
    ago(150, user('[yoicks] theme-toggle: working → done')),
    ago(
      149,
      said(
        '<!-- topic dark-mode (theme-toggle): PR #57 adds the toggle; CI is green -->\nPR #57 is open: a toggle in the header, kept in localStorage. CI is green.',
      ),
    ),
    ago(120, user('Also rebuild the docs search index, the results miss the new pages.')),
    ago(
      119,
      said('<!-- topic search-index (indexer): rebuilding the docs search index -->\nStarted **indexer** in `docs`.'),
    ),
    ago(95, user('[yoicks] flaky-test: working → done')),
    ago(
      94,
      said(
        '<!-- topic sidebar-flake (flaky-test): found it: a timer the test never waits for -->\nFound it: the test reads the sidebar before a `setTimeout(0)` fires. **flaky-test** is writing the fix.',
      ),
    ),
    ago(
      70,
      user(
        `${quoteLine('you', 'PR #57 is open: a toggle in the header, kept in localStorage. CI is green.')}\n\nLooks good, merge it.`,
      ),
    ),
    ago(
      69,
      said(
        '<!-- topic dark-mode (theme-toggle): #57 merged, the worker and its worktree are gone -->\nMerged #57 and cleaned up **theme-toggle**.\n\n---\n\n' +
          '<!-- topic release-0-5: 0.5 has six merged PRs since 0.4 -->\nWith #57 in, 0.5 has six merged PRs since 0.4. I drafted the release notes.',
      ),
    ),
    ago(55, user('[yoicks] indexer: working → done')),
    ago(
      54,
      said(
        '<!-- topic search-index (indexer): index rebuilt: 412 pages, the 9 new ones found -->\nRebuilt: 412 pages, and the 9 new ones show up in search now.',
      ),
    ),
    ago(45, user('How much of the weekly limit is left?')),
    ago(44, said('About 60% of the week is left; it resets on Monday.')),
    ago(40, user('Start a review of PR #119.')),
    ago(39, said('<!-- topic pr-119-review (review): reviewing the to-do list PR -->\nStarted **review** on #119.')),
    ago(25, user('[yoicks] flaky-test: working → done')),
    ago(
      24,
      said(
        '<!-- topic sidebar-flake (flaky-test): PR #131 waits for the timer; 200 runs, no failure -->\nPR #131 is open: the test now waits for the timer. 200 runs in a row passed.',
      ),
    ),
    ago(
      11,
      said(
        '<!-- topic pr-119-review (review): two findings: fix them in the PR, or only comment? -->\n**review** found two things in #119:\n\n- the due date is read in UTC\n- no test for an empty list\n\n' +
          'Should it fix them in the PR, or only comment?\n\n---\n\n<!-- topic release-0-5: the notes are drafted: ship 0.5 today? -->\nThe notes for 0.5 are ready. Ship it today?',
      ),
    ),
  ],
  // topics at their longest (a slug of 48 characters, workers' names of 32, a summary with a path no line can break), for
  // the shots that check nothing of them goes past its box (shots/topics.tsx's topic-long…)
  'long-topics': [
    ago(30, user('Rewrite the config loader, and redo the settings form.')),
    ago(
      29,
      said(
        '<!-- topic config-loader-rewrite-with-every-old-format-test (loader-migration-for-formats-1-4, settings-form-layout-redesign-v2): ' +
          'PR #412 moves /home/u/src/app/internal/config/loader_migration_compatibility_layer_for_every_older_format.go behind a flag, ' +
          'the tests of every older format pass, and the docs page waits for a review -->\nBoth workers are on it.',
      ),
    ),
    ago(
      10,
      said(
        '<!-- topic settings-form-redesign-and-its-new-screenshots (settings-form-layout-redesign-v2): the new layout is in PR #415 -->\n' +
          'Its screenshots wait for your look.',
      ),
    ),
  ],
  // a topic and its branches (shots/topics.tsx's topic-family…): more than its links show at once, one of them named from
  // another branch, one at its longest, review's updated since the last look (work's activity); then a topic on its own
  'topic-family': [
    ago(200, user('Add a dark mode to site.')),
    ago(
      199,
      said('<!-- topic dark-mode (theme-toggle): a toggle in the header -->\nStarted **theme-toggle** in `site`.'),
    ),
    ago(170, user('The chart lines are hard to see on the dark background.')),
    ago(
      169,
      said(
        '<!-- topic chart-colors (chart-fix): the lines get a color per background -->\n<!-- parent dark-mode -->\nThat is a PR of its own. Started **chart-fix** on it.',
      ),
    ),
    ago(
      150,
      said(
        '<!-- topic print-styles-with-every-chart-in-its-light-color (print-stylesheet-for-the-reports): ' +
          'PR #63 prints every page in the light colors, the charts, the tables and the code blocks too, whatever the page on screen shows -->\n' +
          '<!-- parent dark-mode -->\nPR #63 is open.',
      ),
    ),
    ago(
      120,
      said(
        '<!-- topic mail-theme: dark mails too, or colors that also read inverted? -->\n<!-- parent dark-mode -->\nMail apps invert the colors on their own. Which one?\n\n- A: colors that read both ways (what I would do)\n- B: a dark version of each mail',
      ),
    ),
    ago(90, user('#57 is merged.')),
    ago(
      89,
      said(
        '<!-- topic dark-mode (theme-toggle): #57 merged, the rest goes on in its branches -->\nCleaned up **theme-toggle**. The charts go on in `chart-colors`.',
      ),
    ),
    ago(
      40,
      said('<!-- topic search-index (indexer): index rebuilt, 412 pages -->\nThe 9 new pages show up in search now.'),
    ),
    ago(
      30,
      said('<!-- topic chart-colors (chart-fix): PR #62 waits for its merge -->\nPR #62 is open and its CI is green.'),
    ),
    ago(
      4,
      said(
        '<!-- topic chart-legend (review): PR #64 is open, CI is running -->\n<!-- parent chart-colors -->\nThe legend had the same problem.',
      ),
    ),
  ],
};
