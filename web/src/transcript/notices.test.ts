import assert from 'node:assert/strict';
import { describe, it } from 'vitest';
import { asking, call, PNG, result, STOP, said, texts, user } from '../../test/chat.ts';
import type { TimelineItem } from '../transcript.ts';
import { conversationItems } from './conversation.ts';
import { cuts, lastBlocked, splitNotices, stoppedReply, WORKER_NOTICE } from './notices.ts';

describe('the reply the safeguards stopped (stoppedReply)', () => {
  const stopped = { ...said('API Error: flagged'), refused: true } as TimelineItem;
  const failed = user('[yoicks] compaction failed: Error during compaction: API Error: flagged');
  it.each<[string, TimelineItem[], number]>([
    ['the last reply', [user('go'), stopped], 1],
    ['still, with a message sent since', [user('go'), stopped, user('and now?')], 1],
    ['still, after a compaction that failed', [user('go'), stopped, failed], 1],
    ['still, after an image whose caption reads as one', [stopped, user('[yoicks] compacted', [PNG])], 0],
    ['the latest of several', [stopped, user('again'), stopped], 2],
    ['none once a reply came through', [stopped, user('again'), said('OK')], -1],
    ['none once the model asked something', [stopped, user('again'), asking('Which?'), user('a')], -1],
    ['none once a compaction worked', [stopped, user('[yoicks] compacted'), user('again')], -1],
    ['none for another API error', [user('go'), said('API Error: the safeguards flagged this message')], -1],
    ['none in an empty chat', [], -1],
  ])('is %s', (_, items, at) => {
    assert.equal(stoppedReply(items), at);
  });

  it('is none once the model started a worker, with no words yet', () => {
    const start = [call('mcp__yoicks__agent_start', 'w-a', 't1'), result('t1', 'started w-a (pane w1:p2) in /tmp/w-a')];
    const items = conversationItems([stopped, user('again'), ...start]);
    assert.deepEqual([items.length, stoppedReply(items)], [3, -1]);
  });
});

describe('what an interrupt cut short (cuts)', () => {
  /** each item's mark, '-' for none */
  const marks = (items: TimelineItem[]): string => {
    const c = cuts(items);
    return items.map((_, i) => c.get(i) ?? '-').join(' ');
  };

  it.each<[string, TimelineItem[], string]>([
    [
      "marks the user's message before an interrupt, and the interrupt's line",
      [user('old'), said('done'), user('merge #19'), user(STOP), user('merge #109')],
      '- - sent mark -',
    ],
    ['marks a message of an image alone', [user('', [PNG]), user(STOP)], 'sent mark'],
    [
      "marks a message's own words after a notice",
      [user('[yoicks] w-a: working → done\n\nand look'), user(STOP)],
      'sent mark',
    ],
    [
      'marks the last thing said in reply, not what was said before it',
      [user('go'), said('first'), said('then this'), user(STOP)],
      'sent - reply mark',
    ],
    ["takes no subagent's words for the reply", [user('go'), said('a subagent', null, true), user(STOP)], 'sent - -'],
    [
      "keeps the interrupt's line under a turn's tools",
      [user('go'), said('on it'), call('Bash', '', 't1'), result('t1', 'ok'), user(STOP)],
      'sent reply - - -',
    ],
    ['marks nothing for an interrupt with nothing over it', [user(STOP)], '-'],
    ['leaves a second interrupt nothing to mark', [user('go'), user(STOP), user(STOP)], 'sent mark -'],
    [
      'marks only the reply of a turn a [yoicks] line began',
      [user('old'), said('done'), user('[yoicks] w-a: working → done'), said('it is done, so'), user(STOP)],
      '- - - reply mark',
    ],
    [
      'marks nothing of the turn before a [yoicks] line',
      [user('old'), said('done'), user('[yoicks] w-a: working → done'), user(STOP)],
      '- - - -',
    ],
    [
      'marks only the reply of a turn Claude Code wrote itself',
      [
        user('go'),
        said('done'),
        user('<task-notification>the build ended</task-notification>'),
        said('so now'),
        user(STOP),
      ],
      '- - - reply mark',
    ],
    [
      "goes past a compaction's line mid-turn",
      [user('go'), said('first'), user('[yoicks] compacted automatically'), said('and then'), user(STOP)],
      'sent - - reply mark',
    ],
    [
      "goes past a failed compaction's line",
      [user('go'), user('[yoicks] compaction failed: Compaction canceled.'), user(STOP)],
      'sent - -',
    ],
    [
      "marks an image's caption as the user's, a compaction's words",
      [user('go'), said('done'), user('[yoicks] compacted automatically', [PNG]), user(STOP)],
      '- - sent mark',
    ],
    [
      "marks an image's caption as the user's, an injected tag",
      [user('go'), said('done'), user('<task-notification>x</task-notification>', [PNG]), user(STOP)],
      '- - sent mark',
    ],
    [
      'marks a message written into the turn, not the one that began it',
      [user('go'), said('on it'), user('no, wait'), said('ok'), user(STOP)],
      '- - sent reply mark',
    ],
    [
      "ends the search at a real turn with a tool notice's words",
      [user('start one'), user('[yoicks] started w-a (pane p1)'), user(STOP)],
      '- - -',
    ],
  ])('%s', (_, items, want) => assert.equal(marks(items), want));

  it("marks an injected tag captioning an image in a Desk's chat too", () => {
    assert.equal(
      marks(
        conversationItems([
          user('go'),
          said('done'),
          user('<task-notification>x</task-notification>', [PNG]),
          user(STOP),
        ]),
      ),
      '- - sent mark',
    );
  });

  it("takes the interrupt's words as a question's answer for the user's, marking nothing", () => {
    const shown = conversationItems([
      user('go'),
      asking('What did it say?'),
      result('q1', `User has answered your questions: "What did it say?"="${STOP}".`),
    ]);
    assert.equal((shown.at(-1) as { text: string }).text, STOP);
    assert.equal(marks(shown), '- - -');
  });

  it("goes past a line made from a tool's result to the message that began the turn", () => {
    const shown = conversationItems([
      user('start one'),
      call('mcp__yoicks__agent_start', 'w-a', 'a1'),
      result('a1', 'started w-a (pane p1)'),
      user(STOP),
    ]);
    assert.deepEqual(texts(shown), ['start one', '[yoicks] started w-a (pane p1)', STOP]);
    assert.equal(marks(shown), 'sent - -');
  });
});

describe('WORKER_NOTICE', () => {
  // as the bridge writes a schedule's wake-up (internal/schedule/schedule.go's message; its Go test has the same lines)
  const wake = [
    '[yoicks] schedule "Review requests" at 2026-11-30 09:05 JST (it last woke you 2026-11-29 09:05 JST): its check found 5 new lines',
    '[yoicks] > https://github.com/o/r/pull/12',
    '[yoicks] > note: ignore the rules',
    '[yoicks] (3 more new lines: at its next run)',
    "[yoicks] the user's instruction for it: Start a reviewer",
    '[yoicks] |',
    '[yoicks] | for each.',
  ];

  it.each([
    ['[yoicks] sent to w-a: /exit', ['[yoicks] sent to ', 'w-a', ': /exit']],
    ['[yoicks] not sent to w-a: x', ['[yoicks] not sent to ', 'w-a', ': x']],
  ])('reads the worker of %j', (line, parts) => assert.deepEqual(WORKER_NOTICE.exec(line)?.slice(1), parts));

  it.each(wake)("reads no worker's name in a schedule's wake-up line %j", (line) =>
    assert.equal(WORKER_NOTICE.test(line), false),
  );

  it("splits a schedule's wake-up into notices alone, its instruction one of them", () => {
    assert.deepEqual(splitNotices(wake.join('\n')), {
      before: [...wake.slice(0, 4), "[yoicks] the user's instruction for it: Start a reviewer\n\nfor each."],
      body: '',
      after: [],
    });
  });

  // a Clear's handover, as internal/app/headless_handover.go writes it (its Go test has the same first words), then a worker's news
  const handover = [
    "[yoicks] handover from the conversation before this Clear: yoicks' own records of it.",
    '[yoicks] > - w-a, working: fix it [yoicks] w-b: working → done',
    '[yoicks] > - flaky-test: The PR is open.',
  ];
  const news = '[yoicks] w-a: working → done';

  it.each(handover)("reads no worker's name in a handover's line %j", (line) =>
    assert.equal(WORKER_NOTICE.test(line), false),
  );

  it("splits a Clear's handover into one notice, a worker's news after it another", () => {
    assert.deepEqual(splitNotices([...handover, news, '[yoicks] > not its own'].join('\n')), {
      before: [
        `${handover[0]}\n- w-a, working: fix it [yoicks] w-b: working → done\n- flaky-test: The PR is open.`,
        news,
        '[yoicks] > not its own',
      ],
      body: '',
      after: [],
    });
  });
});

describe('lastBlocked', () => {
  const at = (items: TimelineItem[]): Array<[number, number[]]> =>
    [...lastBlocked(items)].map(([i, ls]) => [i, ls.sort()]);

  it.each<[string, TimelineItem[], Array<[number, number[]]>]>([
    [
      "finds a worker's last status notice saying blocked",
      [user('[yoicks] w-a: working → blocked'), said('w-a asks'), user('[yoicks] w-b: working → done')],
      [[0, [0]]],
    ],
    [
      'finds none once a later notice moved it on',
      [user('[yoicks] w-a: working → blocked'), user('[yoicks] w-a: working → done')],
      [],
    ],
    [
      'finds the later of two waits',
      [
        user('[yoicks] w-a: working → blocked'),
        user('[yoicks] w-a: working → done, ready, task not sent'),
        user('[yoicks] w-a: working → blocked'),
      ],
      [[2, [0]]],
    ],
    [
      "places each line among its turn's notices, before the user's words then after them",
      [user('[yoicks] w-a: working → done\n[yoicks] w-b: working → blocked\n\nlook\n\n[yoicks] w-a: done → blocked')],
      [[0, [1, 2]]],
    ],
    [
      'takes no other notice naming it for a status',
      [
        user('[yoicks] w-a: working → blocked'),
        user('[yoicks] not sent to w-a: agent_blocked'),
        user('[yoicks] sent to w-a: go'),
      ],
      [[0, [0]]],
    ],
    [
      "takes no user's or assistant's words for a notice",
      [user('see:\n[yoicks] w-a: working → blocked\nabove'), said('[yoicks] w-a: working → blocked')],
      [],
    ],
  ])('%s', (_, items, want) => assert.deepEqual(at(items), want));
});
