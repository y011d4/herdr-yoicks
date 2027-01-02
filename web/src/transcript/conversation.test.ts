import assert from 'node:assert/strict';
import { describe, it } from 'vitest';
import { asking, call, result, said, texts, user } from '../../test/chat.ts';
import type { TimelineItem } from '../transcript.ts';
import { askAnswer, conversationItems, latestActivity, todoSource } from './conversation.ts';
import { splitThread } from './posts.ts';
import { originalLine, parseQuote, quoteLine } from './quotes.ts';

describe('conversationItems (desk chat)', () => {
  const stray = result('x', 'out');

  it('keeps only the user/assistant words, dropping tools, injected turns and subagents', () => {
    const items = [
      user('fix it'),
      call('Bash', 'herdr agent list'),
      stray,
      user('<task-notification> done'),
      said('sub', null, true),
      said('done!'),
    ];
    assert.deepEqual(texts(conversationItems(items)), ['fix it', 'done!']);
  });

  it('hides only Claude Code\'s injected tags, not user text that starts with "<"', () => {
    const injected = [
      '<system-reminder>x',
      '<local-command-stdout>x',
      '<command-name>/clear</command-name>',
      '<bash-input>ls',
    ];
    const own = ['<pasted_content>log</pasted_content>', '<div> is broken', '< 3 items?'];
    assert.deepEqual(texts(conversationItems([...injected, ...own].map((t) => user(t)))), own);
  });

  describe("an orchestrator's message of several posts", () => {
    const at = (text: string): TimelineItem => said(text, 5);

    it('splits it at its --- lines into posts, each with its time, an empty one none', () => {
      assert.deepEqual(
        conversationItems([at('**w-a**: PR #1 is open.\n\n---\n\n**w-b**: which base?\n\n-----  \n\n\n---\n')]),
        [at('**w-a**: PR #1 is open.'), at('**w-b**: which base?')],
      );
    });

    it('gives each post its own quote', () => {
      assert.deepEqual(
        texts(conversationItems([at('**w-a**: PR #1 is open.\n\n---\n\n**w-b**: which base?')])).map((t) =>
          quoteLine('you', t),
        ),
        ['> Replying to your message: w-a: PR #1 is open.', '> Replying to your message: w-b: which base?'],
      );
    });

    // Markdown's other rules, a heading's underline, a `---` with text right after it, front matter, one in a quote,
    // a table, a list or a code block (fenced, indented), a line with more on it; a fence inside a longer one, or of the
    // other character, is the code's: neither a cut nor a hidden tag line under it
    it.each([
      'a\n\n***\n\nb',
      'a\n\n___\n\nb',
      'a\n\n- - -\n\nb',
      'a\n\n===\n\nb',
      'Title\n---\n\nb',
      'a\n\n---\nb',
      '---\ntitle: x\n---\n\nbody',
      'a\n\n> ---\n\nb',
      '| a |\n|---|\n| b |',
      '- a\n\n    ---\n\n- b',
      'a\n```\n\n---\n\n```\nb',
      'a -- b\n\n--- b\n\nc',
      ' padded \n',
      '````\n```\n\n---\n\n<!-- thread w-a: s -->\nx\n```\n````',
      '~~~\n```\n\n---\n\n```\n~~~',
      '```\n~~~\n\n---\n\n~~~\n```',
    ])('never cuts %j', (whole) => {
      const one = at(whole);
      assert.ok(conversationItems([one])[0] === one);
    });

    it("never cuts the user's own message", () =>
      assert.deepEqual(texts(conversationItems([user('a\n\n---\n\nb')])), ['a\n\n---\n\nb']));
  });

  describe("a Desk's posts' tags", () => {
    it('drops a post of a lone tag without a summary, but not one with a summary, several workers or names that do not read', () => {
      assert.deepEqual(
        texts(
          conversationItems([
            said(
              '<!-- thread w-a -->\n\n---\n\n<!-- thread w-a: merged -->\n\n---\n\n<!-- thread w-a, w-b -->\n\n---\n\n<!-- thread Bad -->',
            ),
          ]),
        ),
        ['<!-- thread w-a: merged -->', '<!-- thread w-a, w-b -->', '<!-- thread Bad -->'],
      );
    });

    it('keeps a post of a tag naming nobody alone, but an empty one', () => {
      const alone = ['<!-- thread w-a：マージした -->', '<!-- thread Flaky Test: merged -->'];
      assert.deepEqual(texts(conversationItems([said([...alone, '<!-- thread -->'].join('\n\n---\n\n'))])), alone);
    });

    it('shows nothing of a post that is only comment lines', () => {
      assert.deepEqual(
        conversationItems([said('<!-- threads w-a -->\n\n---\n\nhi\n<!-- thread w-a -->')]).map((i) =>
          splitThread((i as { text: string }).text).body.trim(),
        ),
        ['hi'],
      );
    });
  });

  describe("a to-do item's source (todoSource)", () => {
    const todo = (id: string): TimelineItem => call('mcp__yoicks__todo', '', id);
    const done = (forId: string): TimelineItem => result(forId, "the user's to-do list (1):\n- a1b2c3: merge it");
    const chat = (): TimelineItem[] => {
      const calls = new Map();
      const first = conversationItems(
        [user('what is left?'), said('Looking.'), todo('toolu_1'), done('toolu_1')],
        calls,
      );
      return [
        ...first,
        ...conversationItems([said('PR #1 is ready.\n\n---\n\nAlso: CI is green.'), said('later words')], calls),
      ];
    };

    it('hides a todo call and its result', () => {
      assert.deepEqual(
        texts(conversationItems([user('what is left?'), said('Looking.'), todo('toolu_1'), done('toolu_1')])),
        ['what is left?', 'Looking.'],
      );
    });

    it('is the first post after its call, across appends', () => {
      const items = chat();
      assert.deepEqual(todoSource(items, 'toolu_1'), { lines: [quoteLine('you', 'PR #1 is ready.')], post: items[2] });
    });

    it('is none for a call not in the chat', () => assert.equal(todoSource(chat(), 'toolu_9'), null));

    it('quotes a tagged post without its tag', () => {
      const tagged = conversationItems([
        todo('toolu_3'),
        said('<!-- thread w-a: PR #2 is ready -->\nIts CI is green.'),
      ]);
      assert.deepEqual(todoSource(tagged, 'toolu_3')!.lines, [quoteLine('you', 'Its CI is green.')]);
    });

    it("is first the post an Add to to-do quoted, past a line made from a tool's result", () => {
      const quoted = 'Pick **A** or B';
      const add = conversationItems([
        said(quoted),
        user(quoteLine('add', quoted)),
        todo('toolu_2'),
        done('toolu_2'),
        call('mcp__yoicks__agent_start', 'w-a'),
        result('mcp__yoicks__agent_start', 'started w-a (pane p1)'),
        said('Added it.'),
      ]);
      assert.deepEqual(todoSource(add, 'toolu_2')!.lines, [
        originalLine(parseQuote(quoteLine('add', quoted))!),
        quoteLine('you', 'Added it.'),
      ]);
      assert.equal(todoSource(add, 'toolu_2')!.lines[0], quoteLine('you', quoted), "the quoted post's own quote line");
    });
  });

  it("shows the use of a tool of the Desk's own MCP server with its result as it is, and no other tool's", () => {
    const use = (id: string, name: string): TimelineItem => ({ ...asking('?'), id, name, ask: [] }) as TimelineItem;
    const own = [use('t1', 'mcp__shell__run'), result('t1', 'answered: "A?"="x"', false, 5)];
    const others = ['mcp__yoicks__overview', 'Bash'].flatMap((name, i) => [
      use(`o${i}`, name),
      result(`o${i}`, 'x', false, 5),
    ]);
    assert.deepEqual(conversationItems([...own, ...others]), own);
  });

  describe('a question (AskUserQuestion)', () => {
    const answered = (text: string, isError = false): TimelineItem => result('q1', text, isError, 5);
    const cutShort = (text: string, isError = false): TimelineItem =>
      ({ ...answered(text, isError), truncated: true }) as TimelineItem;
    // the result of the question asked in an earlier append
    const answer = (res: TimelineItem): TimelineItem[] => {
      const asks = new Map();
      conversationItems([asking('好きな果物は？')], asks);
      return conversationItems([res], asks);
    };
    const listed =
      'The user wants to clarify these questions.\n    Questions asked:\n- "好きな果物は？"\n  Answer: ばなな, りんご\n- "いつ？"\n  (No answer provided)\n- "量は？"\n  Answer: 2 個\nくらい';

    it("keeps a question in a Desk's chat", () =>
      assert.deepEqual(
        conversationItems([user('聞いて'), asking('?')]).map((i) => i.kind),
        ['user', 'tool_use'],
      ));

    it.each([
      [
        "shows its answer as the user's, across appends (Claude Code 2.1.322's wording)",
        'Your questions have been answered: "好きな果物は？"="ばなな \\"完熟\\"". You can now continue with these answers in mind.',
        false,
        'ばなな "完熟"',
      ],
      [
        "shows Chat about this (Claude Code's refusal) as a notice",
        'The user wants to clarify these questions.\n    This means they may…\n- "好きな果物は？"\n  (No answer provided)',
        true,
        '[yoicks] Chat about this',
      ],
    ])('%s', (_, text, isError, shown) =>
      assert.deepEqual(answer(answered(text, isError)), [user(shown, undefined, 5)]),
    );

    it('reads one line per question of several answered', () =>
      assert.equal(askAnswer('answered: "A?"="x", "B?"="y, z". Go on.'), 'A?: x\nB?: y, z'));

    it.each([
      ['keeps a result naming no answer as it is (refused, interrupted)', answered('ほげ', true), 'tool_result'],
      [
        'keeps a result cut short as it is, as it may name only some answers',
        cutShort('answered: "A?"="x", "B?"="y'),
        'tool_result',
      ],
      [
        'takes an answer quoting the deferred words for an answer',
        answered('answered: "A?"="This question is deferred: no"'),
        'user',
      ],
    ])('%s', (_, res, kind) => assert.equal(answer(res)[0].kind, kind));

    it.each([
      [
        "shows a question put off (the bridge's deferredMessage) as a notice",
        answered(
          "This question is deferred: the user hasn't answered it yet (they put it off, or news for you waited behind it). …",
          true,
        ),
        ['[yoicks] Answer later'],
      ],
      [
        'keeps the answers given before Chat about this, a line each',
        answered(listed, true),
        ['好きな果物は？: ばなな, りんご\n量は？: 2 個\nくらい', '[yoicks] Chat about this'],
      ],
      [
        'keeps the entries before the cut of a Chat about this cut short',
        cutShort(listed.slice(0, -4), true),
        ['好きな果物は？: ばなな, りんご', '[yoicks] Chat about this'],
      ],
    ])('%s', (_, res, want) => assert.deepEqual(texts(answer(res)), want));

    it("takes an answer quoting Chat about this's words for an answer", () => {
      const shown = answer(
        answered(
          'The user answered: "好きな果物は？"="The user wants to clarify these questions.\\n". Read the answers carefully.',
        ),
      );
      assert.equal(shown[0].kind, 'user');
      assert.notEqual((shown[0] as { text: string }).text, '[yoicks] Chat about this');
    });
  });

  describe('a worker started (agent_start)', () => {
    const start = call('mcp__yoicks__agent_start', '', 's1');
    const started = (text: string, isError = false): TimelineItem[] => {
      const calls = new Map();
      conversationItems([start], calls);
      return conversationItems([result('s1', text, isError, 7), stray], calls);
    };

    it('hides the call until its result', () =>
      assert.deepEqual(
        conversationItems([user('頼んで'), start]).map((i) => i.kind),
        ['user'],
      ));

    it("shows the bridge's answer as a [yoicks] notice, across appends", () => {
      assert.deepEqual(
        started(
          'started w-a (pane w8H:p1) in /r; delivered to w-a: you are woken when it finishes or stops for an answer',
        ),
        [
          user(
            '[yoicks] started w-a (pane w8H:p1) in /r; delivered to w-a: you are woken when it finishes or stops for an answer',
            undefined,
            7,
          ),
        ],
      );
    });

    it('shows an undelivered start on one line', () => {
      assert.deepEqual(texts(started('started w-a (pane p) in /r; not delivered to w-a:\nagent_pane_busy', true)), [
        '[yoicks] started w-a (pane p) in /r; not delivered to w-a: agent_pane_busy',
      ]);
    });

    it("hides another yoicks tool's result", () => {
      assert.deepEqual(
        conversationItems([
          call('mcp__yoicks__agent_read', 'w-a'),
          result('mcp__yoicks__agent_read', 'screen', false, 7),
        ]),
        [],
      );
    });
  });

  describe('a task sent to a worker (agent_prompt)', () => {
    // its summary is `<name>: <the text's first line>` (internal/transcript/normalize.go)
    const prompt = (summary: string): TimelineItem => call('mcp__yoicks__agent_prompt', summary, 'p1');
    const sent = (summary: string, text: string, isError = false): string[] => {
      const calls = new Map();
      conversationItems([prompt(summary)], calls);
      return texts(conversationItems([result('p1', text, isError, 8)], calls));
    };
    const delivered = 'delivered to w-a: you are woken when it finishes or stops for an answer';

    it('hides the call until its result', () =>
      assert.deepEqual(conversationItems([prompt('w-a: Also add a test for the redirect')]), []));

    it.each([
      [
        'its first line',
        'w-a: Also add a test for the redirect',
        '[yoicks] sent to w-a: Also add a test for the redirect',
      ],
      ['a /exit', 'w-a: /exit', '[yoicks] sent to w-a: /exit'],
      ['cut at 50 characters', 'w-a: ' + 'あ'.repeat(60), `[yoicks] sent to w-a: ${'あ'.repeat(50)}…`],
      [
        'cut with no space left before the …',
        `w-a: ${'x'.repeat(49)} and more`,
        `[yoicks] sent to w-a: ${'x'.repeat(49)}…`,
      ],
    ])('shows a delivered task as sent to its worker (%s)', (_, summary, shown) =>
      assert.deepEqual(sent(summary, delivered), [shown]),
    );

    it.each([
      ['w-a: go', 'not delivered to w-a:\nagent_not_found', true, '[yoicks] not sent to w-a: agent_not_found'],
      [
        'w-a: go',
        'task not sent: w-a waits on a question in its pane; you are woken when it is ready',
        false,
        '[yoicks] not sent to w-a: w-a waits on a question in its pane; you are woken when it is ready',
      ],
      [
        'w-b: go',
        'refused: w-b is not an agent of this Claude account',
        true,
        '[yoicks] not sent to w-b: refused: w-b is not an agent of this Claude account',
      ],
    ])("shows a task not sent with the bridge's reason (%j)", (summary, text, isError, shown) =>
      assert.deepEqual(sent(summary, text, isError), [shown]),
    );
  });

  it.each([
    ['/r-wt-x', 'removed /r-wt-x and branch x', false, '[yoicks] removed /r-wt-x and branch x'],
    [
      '/r-wt-y',
      'refused: an agent still runs in it (end it with /exit first); /r-wt-y was left as it is',
      true,
      '[yoicks] refused: an agent still runs in it (end it with /exit first); /r-wt-y was left as it is',
    ],
  ])("shows worktree_remove's result for %s as a notice", (summary, text, isError, shown) => {
    assert.deepEqual(
      texts(conversationItems([call('mcp__yoicks__worktree_remove', summary, 'r1'), result('r1', text, isError)])),
      [shown],
    );
  });

  describe('a suggestions block', () => {
    const split =
      '…first post…\n<!-- suggest\n#258 マージした\n-->\n\n---\n\n…second post…\n<!-- suggest\n直して\nそのままでいい\n-->';
    it.each([
      [
        'is its own post’s, never in its words',
        split,
        ['…first post…|#258 マージした', '…second post…|直して|そのままでいい'],
      ],
      ['stands for the blank line over a ---', 'one\n<!-- suggest\na\n-->\n---\n\ntwo', ['one|a', 'two']],
      ['alone at a reply’s end is its last post’s', 'one\n\n---\n\ntwo\n\n<!-- suggest\na\n-->', ['one', 'two|a']],
      ['alone is no post', '<!-- suggest\nok\n-->', []],
    ])('%s', (_, text, want) => {
      const posts = conversationItems([said(text)]) as Extract<TimelineItem, { kind: 'assistant' }>[];
      assert.deepEqual(
        posts.map((i) => [i.text, ...(i.suggest ?? [])].join('|')),
        want,
      );
    });
  });

  it("cuts a turn Claude Code joined of several sent messages into them again, the turn's id the last one's", () => {
    const sent = [
      'hm',
      '> Replying to your message: PR #1\n\n> Reading: a — PR #1\n\nmerged\n',
      '> To-do: look (id t1)\n\ndone',
      '> Add to to-do: PR #1',
      'and on',
      '> Reading: a — PR #1\n\n> not a quote line\nand on',
    ];
    const items = conversationItems([{ ...user(sent.join('\n')), id: 'u4' } as TimelineItem]);
    assert.deepEqual(texts(items), sent);
    assert.deepEqual(
      items.filter((i) => 'id' in i && i.id === 'u4'),
      items.slice(5),
    );
  });
});

describe('latestActivity', () => {
  const step = 'Bash herdr agent start w-x';

  it.each<[string, TimelineItem[], string | null, string | null]>([
    ['is the latest tool with its summary', [user('go'), call('Bash', 'herdr agent start w-x')], null, step],
    ['keeps the step shown through a result', [result('x', 'out')], step, step],
    ['is none once it speaks', [said('started w-x')], step, null],
    ['names an MCP tool by its own name', [call('mcp__yoicks__agent_read', 'w-x')], null, 'agent_read w-x'],
  ])('%s', (_, items, shown, want) => assert.equal(latestActivity(items, shown), want));
});
