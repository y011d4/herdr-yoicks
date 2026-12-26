import assert from 'node:assert/strict';
import { describe, it } from 'vitest';
import { quick, rules } from '../../test/chat.ts';
import { renderMarkdown } from './markdown.ts';
import { foldPost, shows, splitPosts, splitSuggestions, splitThread } from './posts.ts';

describe('splitPosts', () => {
  it('cuts at a --- after a closed code block', () =>
    assert.deepEqual(splitPosts('a\n```\n\n---\n\n```\n\n---\n\nb'), ['a\n```\n\n---\n\n```', 'b']));

  it('makes no post of breaks alone', () => assert.deepEqual(splitPosts('---\n\n ---\n'), []));
});

describe('splitSuggestions', () => {
  const quoted = '````md\n```\n<!-- suggest\na\n-->\n```\n````';

  it.each([
    [
      "takes the hidden block at the end off the words, a list's dash let pass",
      'PR #7 is ready.\n\n<!-- suggest\nマージした\n- not yet\n-->\n',
      { text: 'PR #7 is ready.', suggestions: ['マージした', 'not yet'] },
    ],
    [
      'offers 3 at most, each once, none too long',
      '<!-- suggest\na\nb\na\nc\nd\n' + 'x'.repeat(61) + '\n-->',
      { text: '', suggestions: ['a', 'b', 'c'] },
    ],
    ['takes an empty block off', 'ok <!-- suggest\n-->', { text: 'ok', suggestions: [] }],
    [
      'takes a block not at the end off too',
      '<!-- suggest\na\n--> then more words',
      { text: 'then more words', suggestions: ['a'] },
    ],
    ["leaves a block inside a code block as the code's", quoted, { text: quoted, suggestions: [] }],
    [
      'takes a block after a code block holding an unended one',
      '```\n<!-- suggest\n```\nok\n<!-- suggest\nyes\n-->',
      { text: '```\n<!-- suggest\n```\nok', suggestions: ['yes'] },
    ],
    [
      "never offers markup (a rule, an arrow, a blank line, a comment's opening)",
      'x\n<!-- suggest\nok\n---\n\n- \n->\n<!-- suggest\n--->',
      { text: 'x', suggestions: ['ok'] },
    ],
    [
      'offers the last of several blocks, each ending at its own -->',
      '…first post…\n<!-- suggest\n#258 マージした\n-->\n\n---\n\n…second post…\n<!-- suggest\n直して\nそのままでいい\n-->',
      { text: '…first post…\n\n\n---\n\n…second post…', suggestions: ['直して', 'そのままでいい'] },
    ],
  ])('%s', (_, text, want) => assert.deepEqual(splitSuggestions(text), want));

  it.each(['no block', '<!-- a comment -->', '```\n<!-- suggest\na\n```', '<!-- suggest\na'])(
    'leaves %j as it is',
    (t) => {
      assert.deepEqual(splitSuggestions(t), { text: t, suggestions: [] });
    },
  );

  it.each([
    ['spaces', `${' '.repeat(32768)}x`],
    ['blocks never ended', '<!-- suggest\n'.repeat(20000)],
  ])('reads a long run of %s at once', (_, text) => {
    quick(() => assert.equal(splitSuggestions(text).suggestions.length, 0));
  });
  it('takes the last block that ends off, one never ended after it left as it is', () => {
    assert.deepEqual(splitSuggestions('ok\n<!-- suggest\na\n-->  \t \n<!-- suggest\nb'), {
      text: 'ok\n\n<!-- suggest\nb',
      suggestions: ['a'],
    });
  });
});

describe("splitThread (a Desk's posts' tags)", () => {
  const tag = '<!-- thread w-a: the author proposed wording, waiting -->';

  it.each([
    [
      'its summary keeping a : and a ,',
      '<!-- thread w-a: opened PR #1: 200/200 runs pass, CI green -->\n**w-a** found it.',
      { names: ['w-a'], summary: 'opened PR #1: 200/200 runs pass, CI green', body: '**w-a** found it.' },
    ],
    [
      'several workers, once each, blank lines under it dropped',
      '\n  <!--thread w-a,w-b, w-a-->  \n\n\nBoth touch `render.ts`.',
      { names: ['w-a', 'w-b'], summary: '', body: 'Both touch `render.ts`.' },
    ],
    ['a tag alone', '<!-- thread w-a: merged -->', { names: ['w-a'], summary: 'merged', body: '' }],
    ['an empty summary', '<!-- thread w-a:  -->\nok', { names: ['w-a'], summary: '', body: 'ok' }],
    ['a CRLF line', '<!-- thread w-a: done -->\r\nok', { names: ['w-a'], summary: 'done', body: 'ok' }],
    [
      'a summary of words',
      `${tag}\n**o/r #12**: wording.`,
      { names: ['w-a'], summary: 'the author proposed wording, waiting', body: '**o/r #12**: wording.' },
    ],
    [
      'a topic tag',
      '<!-- topic img (api, ui): PR #1: CI green -->\nx',
      { names: ['api', 'ui'], summary: 'PR #1: CI green', body: 'x', topic: 'img' },
    ],
    [
      'a topic tag naming no worker',
      '<!-- topic img: plan -->',
      { names: [], summary: 'plan', body: '', topic: 'img' },
    ],
    [
      'a topic tag without spaces or a summary',
      '<!--topic img (api)-->\nx',
      { names: ['api'], summary: '', body: 'x', topic: 'img' },
    ],
    [
      'a parent line under a topic tag',
      '<!-- topic img-resize (api): PR #2 -->\n<!-- parent img -->\n\nx',
      { names: ['api'], summary: 'PR #2', body: 'x', topic: 'img-resize', parent: 'img' },
    ],
    [
      'a parent line without spaces, CRLF, its own slug',
      '<!-- topic img: x -->\r\n<!--parent img-->\r\nx',
      { names: [], summary: 'x', body: 'x', topic: 'img', parent: 'img' },
    ],
  ])("reads the tag on a post's first line (%s)", (_, text, want) => assert.deepEqual(splitThread(text), want));

  it('reads each tag rules.md shows the orchestrator as meant', () => {
    const lines = rules()
      .split('\n')
      .map((l) => l.trim());
    const tags = lines.flatMap((l, i) =>
      l.startsWith('<!-- topic') ? [lines[i + 1].startsWith('<!-- parent') ? `${l}\n${lines[i + 1]}` : l] : [],
    );
    assert.deepEqual(
      tags.map((t) => splitThread(`${t}\nwords`)),
      [
        { names: [], summary: 'mock を作り、API、UI の順に進める', body: 'words', topic: 'login-redirect' },
        { names: ['login-api'], summary: 'PR #12 を開いた、CI は緑', body: 'words', topic: 'login-redirect' },
        { names: ['login-api'], summary: 'ログを確認、原因は設定漏れ', body: 'words', topic: 'login-redirect' },
        { names: ['login-api', 'login-ui'], summary: '#12 を先にマージ', body: 'words', topic: 'login-redirect' },
        { names: [], summary: 'PR #13 を開いた', body: 'words', topic: 'update-deps' },
        {
          names: ['audit-fix'],
          summary: 'ログの抜けは別の PR で直す',
          body: 'words',
          topic: 'login-audit',
          parent: 'login-redirect',
        },
      ],
    );
  });

  it.each([
    ['<!-- thread -->', ''],
    ['<!-- thread : x -->', ': x'],
    ['<!-- thread Flaky Test: x -->', 'Flaky Test: x'],
    ['<!-- thread w-a; w-b -->', 'w-a; w-b'],
    ['<!-- thread w-a,, w-b -->', 'w-a,, w-b'],
    ['<!-- thread w-a：マージした -->', 'w-a：マージした'],
  ])('reads %j as naming nobody, its words the summary', (bad, summary) =>
    assert.deepEqual(splitThread(`${bad}\nbody`), { names: [], summary, body: 'body' }),
  );

  it.each([
    '<!-- topic Bad Slug: x -->',
    '<!-- topic img (Api): x -->',
    '<!-- topic img (api,, ui) -->',
    '<!-- topic -->',
  ])('reads %j as no topic, naming nobody', (bad) => {
    assert.equal(splitThread(`${bad}\nbody`).topic, undefined);
    assert.deepEqual(splitThread(`${bad}\nbody`).names, []);
  });

  it.each([
    ['a blank line over it', '<!-- topic img: x -->\n\n<!-- parent a -->\nbody'],
    ['words over it', '<!-- topic img: x -->\nbody\n<!-- parent a -->'],
    ['no slug', '<!-- topic img: x -->\n<!-- parent Dark Mode -->\nbody'],
  ])('hides a parent line that names none (%s), the post in its topic', (_, text) => {
    const { topic, parent, body } = splitThread(text);
    assert.deepEqual([topic, parent, body.trim()], ['img', undefined, 'body']);
  });

  it('reads no parent under a thread tag', () =>
    assert.deepEqual(splitThread('<!-- thread w-a: x -->\n<!-- parent a -->\nbody'), {
      names: ['w-a'],
      summary: 'x',
      body: 'body',
    }));

  it('shows nothing of a post of its two lines alone', () =>
    assert.equal(shows('<!-- topic img -->\n<!-- parent a -->'), false));

  it('reads no topic tag in a code block', () =>
    assert.deepEqual(splitThread('```\n<!-- topic img: x -->\n```').names, []));

  it.each([
    'untagged',
    'hi <!-- thread w-a -->',
    '<!-- thread w-a --> a note <!-- aside -->',
    '<!-- thread w-a: x\n-->',
    '<!-- suggest\na\n-->',
    '',
  ])('reads no tag in %j and keeps it as written', (text) =>
    assert.deepEqual(splitThread(text), { names: [], summary: '', body: text }),
  );

  it.each([
    [
      'hides a tag further down a post as a comment line naming nobody',
      `Here is the summary of the reply.\n\n${tag}\n**o/r #12**: the author proposed wording at 17:58.`,
      {
        names: [],
        summary: '',
        body: 'Here is the summary of the reply.\n\n\n**o/r #12**: the author proposed wording at 17:58.',
      },
    ],
    [
      'hides every line of a post that is an HTML comment alone',
      '<!-- thread w-a -->\n<!-- aside -->\n\nok\n  <!-- suggest a --> \r\nmore',
      { names: ['w-a'], summary: '', body: 'ok\n\nmore' },
    ],
    [
      "keeps a comment line in a code block as the code's",
      `Write it so:\n\n\`\`\`\n${tag}\n\`\`\`\n<!-- after -->`,
      { names: [], summary: '', body: `Write it so:\n\n\`\`\`\n${tag}\n\`\`\`\n` },
    ],
  ])('%s', (_, text, want) => assert.deepEqual(splitThread(text), want));

  it.each([
    '> ~~~sh\n> a\n<!-- c -->\n> b',
    '> ~~~sh\n> a\n  <!-- c -->\n> b',
    '* * *\n  > ~~~sh\n  > a\n  <!-- c -->\n  > b',
  ])('ends the block a hidden comment line ended in %j', (md) =>
    assert.equal((renderMarkdown(splitThread(md).body).match(/<blockquote/g) ?? []).length, 2),
  );

  it.each(['', '\n \u3000more'])("goes on with a list item's list past a hidden comment line under it (%j)", (more) => {
    assert.match(
      renderMarkdown(splitThread(`1. Prepare${more}\n   <!-- note -->\n2. Deploy`).body),
      /^<ol class="chat-ol"><li>Prepare[^<]*<\/li><li>Deploy<\/li><\/ol>$/,
    );
  });
});

describe("foldPost (a long Desk post's first lines)", () => {
  const lines = (n: number, f = (i: number) => `l${i}`): string[] => Array.from({ length: n }, (_, i) => f(i + 1));

  it.each([
    ['six lines, blank ones not counted', lines(6).join('\n\n')],
    ['six lines of a list', lines(6, (i) => `- ${i}`).join('\n')],
  ])('leaves a post of %s whole', (_, body) => assert.equal(foldPost(body), null));

  it.each([
    ['seven paragraphs: the first three', lines(7).join('\n\n'), { head: 'l1\n\nl2\n\nl3', hidden: 4 }],
    ['a list: between its items', lines(8, (i) => `- ${i}`).join('\n'), { head: '- 1\n- 2\n- 3', hidden: 5 }],
    ['a code block: before it', 'Run:\n\n```sh\na\nb\nc\nd\ne\n```', { head: 'Run:', hidden: 7 }],
    [
      "a list item's lines under it: before the item",
      '- one\n  more of one\n- two\n  more of two\n  and more\n- three\n- four',
      { head: '- one\n  more of one', hidden: 5 },
    ],
    [
      'a list right under a line: between its items',
      'Done:\nl2\n- a\n- b\n- c\n- d\n- e',
      { head: 'Done:\nl2\n- a', hidden: 4 },
    ],
    [
      'a table right under a line: before it',
      '**Options**\n| | A |\n|---|---|\n| a | 1 |\n| b | 2 |\n| c | 3 |\n| d | 4 |',
      { head: '**Options**', hidden: 6 },
    ],
    ['a heading', 'a\nb\n## Next\nc\nd\ne\nf', { head: 'a\nb', hidden: 5 }],
    [
      'no block starting in its first lines: after its third line all the same',
      lines(8).join('\n'),
      { head: 'l1\nl2\nl3', hidden: 5 },
    ],
    [
      'a code block from its first line: inside it all the same',
      '```\n1\n2\n3\n4\n5\n6\n```',
      { head: '```\n1\n2', hidden: 5 },
    ],
  ])('folds %s', (_, body, want) => assert.deepEqual(foldPost(body), want));

  it('reads a long post at once', () => quick(() => assert.equal(foldPost('a\n'.repeat(20000))?.hidden, 19997)));
});
