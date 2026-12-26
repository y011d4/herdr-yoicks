import assert from 'node:assert/strict';
import { describe, it } from 'vitest';
import { quick } from '../../test/chat.ts';
import { renderMarkdown } from './markdown.ts';

// renderMarkdown must be XSS-safe: all text escaped before formatting
describe('renderMarkdown', () => {
  // The bare URL a transcript line links, or null for none.
  const bare = (md: string): string | null =>
    /<a class="chat-link" href="([^"]*)"[^>]*>\1<\/a>/.exec(renderMarkdown(md))?.[1] ?? null;
  const codes = (md: string): string[] =>
    [...renderMarkdown(md).matchAll(/<code>([\s\S]*?)<\/code>/g)].map((m) => m[1]);

  it.each([
    // inline
    [
      'renders bold, italic (* and _), and strikethrough',
      '**b** *i* _u_ ~~s~~',
      /<strong>b<\/strong> <em>i<\/em> <em>u<\/em> <del>s<\/del>/,
    ],
    [
      'renders inline code and does not format inside it',
      'call `run(**x**)` now',
      /^<p class="chat-p">call <code>run\(\*\*x\*\*\)<\/code> now<\/p>$/,
    ],
    [
      'renders inline code of any backtick run, a longer one around a backtick',
      'a `b` ``c`d`` e',
      /a <code>b<\/code> <code>c`d<\/code> e/,
    ],
    ['renders inline code of a run of three backticks', 'say ```a b``` now', /say <code>a b<\/code> now/],
    ['keeps a line separator inside inline code', '`a\u2028b`', /<code>a\u2028b<\/code>/],
    [
      'does not italicize snake_case identifiers',
      'the foo_bar_baz value',
      /^<p class="chat-p">the foo_bar_baz value<\/p>$/,
    ],
    // as CommonMark: a `_` after punctuation, a code span's or a link's end included, opens emphasis; one after a letter doesn't
    ['italicizes _b_ alone', '_b_', /^<p class="chat-p"><em>b<\/em><\/p>$/],
    ['does not italicize _b_ right after a letter', 'x_b_', /^<p class="chat-p">x_b_<\/p>$/],
    ['italicizes _b_ right after inline code', '`a`_b_', /^<p class="chat-p"><code>a<\/code><em>b<\/em><\/p>$/],
    ['italicizes *b* right after inline code', '`a`*b*', /^<p class="chat-p"><code>a<\/code><em>b<\/em><\/p>$/],
    [
      'italicizes _b_ right after a link',
      '[a](https://a.example)_b_',
      /^<p class="chat-p"><a [^>]*>a<\/a><em>b<\/em><\/p>$/,
    ],
    [
      'keeps ordinary spaced digits intact (placeholder-collision guard)',
      'done in 5 minutes and 3 seconds',
      /done in 5 minutes and 3 seconds/,
    ],
    // links
    [
      'links a markdown link to http(s) with safe rel and target',
      'see [docs](https://example.com/a?b=1&c=2)',
      /<a class="chat-link" href="https:\/\/example\.com\/a\?b=1&amp;c=2" target="_blank" rel="noopener noreferrer">docs<\/a>/,
    ],
    [
      "links a worker's page, the app's own path",
      '[Report](/page/0a1b)',
      /<a class="chat-link" href="\/page\/0a1b" target="_blank" rel="noopener noreferrer">Report<\/a>/,
    ],
    ['keeps a javascript: link as its literal text', '[x](javascript:alert(1))', /\[x\]\(javascript:alert\(1\)\)/],
    [
      'links a bare http(s) URL with the same safe rel and target',
      'PR: https://github.com/o/r/pull/1',
      /PR: <a class="chat-link" href="https:\/\/github\.com\/o\/r\/pull\/1" target="_blank" rel="noopener noreferrer">https:\/\/github\.com\/o\/r\/pull\/1<\/a>/,
    ],
    ['keeps the text around a bare URL', '見て:https://a.example/b。', /見て:<a [^>]*>https:\/\/a\.example\/b<\/a>。/],
    [
      'links a bare URL inside emphasis markers',
      '**https://a.example/b**',
      /<strong><a [^>]*>https:\/\/a\.example\/b<\/a><\/strong>/,
    ],
    // the whole output matched: no internal sentinel leaks
    [
      'resolves inline code nested inside link text (no leaked placeholder)',
      'run [`ls -la`](https://example.com)',
      /^<p class="chat-p">run <a class="chat-link" href="https:\/\/example\.com" target="_blank" rel="noopener noreferrer"><code>ls -la<\/code><\/a><\/p>$/,
    ],
    // blocks
    ['renders an ATX heading h1', '# Title', /<h1 class="chat-h chat-h1">Title<\/h1>/],
    ['renders an ATX heading h3', '### Sub', /<h3 class="chat-h chat-h3">Sub<\/h3>/],
    ['renders an unordered list', '- a\n- b', /<ul class="chat-ul"><li>a<\/li><li>b<\/li><\/ul>/],
    ['renders an ordered list', '1. a\n2. b', /<ol class="chat-ol"><li>a<\/li><li>b<\/li><\/ol>/],
    [
      'nests lists by indentation inside the parent li',
      '- a\n  - a1\n  - a2\n- b',
      /<li>a<ul class="chat-ul"><li>a1<\/li><li>a2<\/li><\/ul><\/li><li>b<\/li>/,
    ],
    // a list cut by a blank line or a code block, or not from 1: numbered as written
    [
      'goes on with the numbers after a blank line',
      '1. a\n\n2. b\n3. c',
      /^<ol class="chat-ol"><li>a<\/li><\/ol><ol class="chat-ol" start="2"><li>b<\/li><li>c<\/li><\/ol>$/,
    ],
    [
      "goes on with the numbers after an item's code block",
      '1. a\n   ```\n   x\n   ```\n2. b',
      /^<ol class="chat-ol"><li>a<\/li><\/ol><div.*<\/div><ol class="chat-ol" start="2"><li>b<\/li><\/ol>$/,
    ],
    [
      'numbers a nested list from its first',
      '- a\n  3. b',
      /<li>a<ol class="chat-ol" start="3"><li>b<\/li><\/ol><\/li>/,
    ],
    // b not swallowed when buildList stops early
    ['does not drop list items when a leading-indented item later dedents', '  - a\n- b', /<li>a<\/li>.*<li>b<\/li>/],
    [
      'renders a blockquote, its markdown inside',
      '> quoted **b**',
      /<blockquote class="chat-quote"><p class="chat-p">quoted <strong>b<\/strong><\/p><\/blockquote>/,
    ],
    ['renders a horizontal rule', '---', /<hr class="chat-hr">/],
    [
      'keeps fenced code blocks verbatim and escaped, dropping the lang line',
      'text\n```js\nconst a = 1 < 2;\n```',
      /<p class="chat-p">text<\/p><div class="chat-code-box group\/code"><pre class="chat-code" data-lang="js"><code>const a = 1 &lt; 2;<\/code><\/pre><\/div>/,
    ],
    ["takes a tilde fence's info string as its language", '~~~python\nx\n~~~', /data-lang="python"/],
    [
      "draws a fence opened on a bullet's line after it",
      '- ```sh\n  x\n  ```\n- next',
      /^<ul class="chat-ul"><li><\/li><\/ul><div class="chat-code-box[^"]*"><pre class="chat-code" data-lang="sh">.*<li>next<\/li>/,
    ],
    [
      "draws a fence opened on a numbered item's line after it",
      '1. a\n2. ```\n   x\n   ```',
      /^<ol class="chat-ol"><li>a<\/li><li><\/li><\/ol><div/,
    ],
    [
      'renders a fence inside a blockquote',
      '> ```\n> a\n> ```',
      /<blockquote class="chat-quote"><div class="chat-code-box[^"]*"><pre class="chat-code"><code>a<\/code>/,
    ],
    [
      'renders GFM tables with alignment',
      '| A | B |\n|:--|--:|\n| 1 | 2 |',
      /<table class="chat-table"><thead><tr><th style="text-align:left">A<\/th><th style="text-align:right">B<\/th>.*<td style="text-align:right">2<\/td>/,
    ],
    [
      'renders inline code in a table cell',
      '| A | B |\n|---|---|\n| `x` | 2 |',
      /<table class="chat-table"><thead><tr><th>A<\/th><th>B<\/th><\/tr><\/thead><tbody><tr><td><code>x<\/code><\/td><td>2<\/td><\/tr><\/tbody><\/table>/,
    ],
    [
      'renders a table right under a line, no blank line between',
      '**Options**\n| | A | B |\n|---|---|---|\n| cost | 1 | 2 |',
      /^<p class="chat-p"><strong>Options<\/strong><\/p><div class="chat-table-wrap"><table class="chat-table"><thead><tr><th><\/th><th>A<\/th><th>B<\/th><\/tr><\/thead><tbody><tr><td>cost<\/td>/,
    ],
    ['renders a table of one column', 'x\n| A |\n|---|\n| 1 |', /^<p class="chat-p">x<\/p>.*<th>A<\/th>.*<td>1<\/td>/],
    [
      'keeps an escaped | in its cell',
      '| a \\| b | C |\n|---|---|\n| 1 | `x\\|y` |',
      /<th>a \| b<\/th>.*<code>x\|y<\/code>/,
    ],
    ['joins wrapped paragraph lines with <br>', 'line one\nline two', /<p class="chat-p">line one<br>line two<\/p>/],
    // safety; the heading's pattern doesn't take a U+2028, the block-start test does: the paragraph takes the line
    [
      "ends on a line that only looks like a block's start (a heading with a line separator in it)",
      '# a\u2028b\n\nnext',
      /^<p class="chat-p"># a\u2028b<\/p><p class="chat-p">next<\/p>$/,
    ],
    [
      'escapes raw HTML so transcripts cannot inject markup',
      '<script>alert(1)</script> & "quote"',
      /^<p class="chat-p">&lt;script&gt;alert\(1\)&lt;\/script&gt; &amp; &quot;quote&quot;<\/p>$/,
    ],
    // the internal placeholders are NUL-delimited: text spelling one stays text, a NUL is dropped
    ['keeps a literal \\u0000 in text as it is', 'x\\u0000y', /^<p class="chat-p">x\\u0000y<\/p>$/],
    ['drops a NUL character', 'x\u0000y', /^<p class="chat-p">xy<\/p>$/],
    [
      "keeps `$` patterns in a nested list item's text as they are",
      "- a\n  - $` $& $'",
      /^<ul class="chat-ul"><li>a<ul class="chat-ul"><li>\$` \$&amp; \$'<\/li><\/ul><\/li><\/ul>$/,
    ],
  ])('%s', (_, md, html) => assert.match(renderMarkdown(md), html));

  // the specs' own examples of what a Desk writes (CM: CommonMark 0.31.2's), without the classes; and bold in Japanese,
  // where CommonMark leaves some of the `**`s next to 「」 or a full-width colon as they are
  it.each([
    ['CM 267', '0. ok', '<ol start="0"><li>ok</li></ol>'],
    ['CM 268', '003. ok', '<ol start="3"><li>ok</li></ol>'],
    [
      'CM 294',
      '- foo\n  - bar\n    - baz\n      - boo',
      '<ul><li>foo<ul><li>bar<ul><li>baz<ul><li>boo</li></ul></li></ul></li></ul></li></ul>',
    ],
    ['CM 296', '10) foo\n    - bar', '<ol start="10"><li>foo<ul><li>bar</li></ul></li></ol>'],
    ['CM 303', 'Foo\n- bar\n- baz', '<p>Foo</p><ul><li>bar</li><li>baz</li></ul>'],
    [
      'CM 305',
      'The number of windows in my house is\n1.  The number of doors is 6.',
      '<p>The number of windows in my house is</p><ol><li>The number of doors is 6.</li></ol>',
    ],
    ['CM 350', '*foo bar*', '<p><em>foo bar</em></p>'],
    ['CM 360', 'foo_bar_', '<p>foo_bar_</p>'],
    ['CM 378', '**foo bar**', '<p><strong>foo bar</strong></p>'],
    ['CM 381', 'foo**bar**', '<p>foo<strong>bar</strong></p>'],
    ['CM 410', '*foo **bar** baz*', '<p><em>foo <strong>bar</strong> baz</em></p>'],
    ['CM 467', '***foo***', '<p><em><strong>foo</strong></em></p>'],
    ['Japanese', '**「重要」**です', '<p><strong>「重要」</strong>です</p>'],
    ['Japanese', 'これは**「重要」**です', '<p>これは<strong>「重要」</strong>です</p>'],
    [
      'Japanese',
      '- **期限：**明日（**必須**）',
      '<ul><li><strong>期限：</strong>明日（<strong>必須</strong>）</li></ul>',
    ],
  ])('renders %s: %j', (_, md, html) => assert.equal(renderMarkdown(md).replace(/ class="[^"]*"/g, ''), html));

  // GFM 0.29's examples of tables: their cells, row by row
  const row = (tr: string): string => [...tr.matchAll(/<(t[hd])\b[^>]*>(.*?)<\/\1>/g)].map((c) => c[2]).join(', ');
  it.each([
    ['GFM 198', '| foo | bar |\n| --- | --- |\n| baz | bim |', ['foo, bar', 'baz, bim']],
    ['GFM 199', '| abc | defghi |\n:-: | -----------:\nbar | baz', ['abc, defghi', 'bar, baz']],
    [
      'GFM 200',
      '| f\\|oo  |\n| ------ |\n| b `\\|` az |\n| b **\\|** im |',
      ['f|oo', 'b <code>|</code> az', 'b <strong>|</strong> im'],
    ],
    ['GFM 201', '| abc | def |\n| --- | --- |\n| bar | baz |\n> bar', ['abc, def', 'bar, baz']],
    ['GFM 204', '| abc | def |\n| --- | --- |\n| bar |\n| bar | baz | boo |', ['abc, def', 'bar, ', 'bar, baz']],
    ['GFM 205', '| abc | def |\n| --- | --- |', ['abc, def']],
  ])('renders the cells of %s: %j', (_, md, want) =>
    assert.deepEqual(renderMarkdown(md).split('</tr>').slice(0, -1).map(row), want),
  );

  // a cell for each missing one took a wide table with many short rows seconds: 9 KB of it, 2 million cells
  it('fills a short row up to its header with one cell', () => {
    const md = `${'a|'.repeat(300)}\n${'-|'.repeat(300)}\n${'b|\n'.repeat(300)}`;
    assert.equal(renderMarkdown(md).split('<td').length - 1, 600);
    assert.match(renderMarkdown('|a|b|c|\n|-|-|-|\n|1|'), /<tr><td>1<\/td><td colspan="2"><\/td><\/tr>/);
  });

  // no table in GFM either (cmark-gfm)
  it.each([
    ['lines with a | in them', 'x\na | b\nc | d'],
    ['a row with no separator under it', 'x\n| a | b |\n| 1 | 2 |'],
    ['a separator of fewer columns', 'x\n| a | b | c |\n|---|---|\n| 1 | 2 | 3 |'],
    ['a separator of more columns, from the first line', '| a | b |\n|---|---|---|'],
  ])('leaves %s as text', (_, md) =>
    assert.equal(renderMarkdown(md), `<p class="chat-p">${md.replace(/\n/g, '<br>')}</p>`),
  );
  it.each(['a\n---', '- a | b\n|---|---|'])('renders %j as no table', (md) =>
    assert.doesNotMatch(renderMarkdown(md), /<table/),
  );

  // crafted text that once made the renderer loop forever or grow a string past its limit
  it('renders text spelling nested placeholders as text', () => {
    const code = '\\u\\u\\u0000000000000\\u\\u\\u000000000000';
    assert.equal(renderMarkdown(`\`${code}\``), `<p class="chat-p"><code>${code}</code></p>`);
  });
  it('renders deeply nested list items with `$` patterns, each once', () => {
    const md = Array.from({ length: 30 }, (_, d) => `${'  '.repeat(d)}- $\`\n`.repeat(2)).join('');
    assert.equal(renderMarkdown(md).split('$`').length - 1, 60);
  });

  // long text that once took the renderer seconds (a regex backtracking over it), or all of its stack
  it.each([
    ['a heading of spaces with a line break in it', `# a${' '.repeat(2048)}\rx`],
    ["a bare URL's tail of brackets", `https://a.example/${')'.repeat(16384)}`],
    ["a bare URL's tail of punctuation", `https://a.example/${'.'.repeat(65536)}x`],
    ['a run of [', '['.repeat(65536)],
    ['a run of link starts', '[a]('.repeat(16384)],
    ['a list item of spaces with a line break in it', `-${' '.repeat(65536)}a\rb`],
    ["a table's separator with spaces after it", `a|b\n|-|-${' '.repeat(65536)}x`],
    ['a run of backticks with one after it', `${'`'.repeat(65536)}a\``],
  ])('renders %s at once', (_, md) => quick(() => renderMarkdown(md)));

  it('renders quotes nested past its depth, the rest as text', () => {
    const html = renderMarkdown(`${'>'.repeat(5000)} x`);
    assert.equal(html.split('<blockquote').length - 1, 10);
    assert.ok(html.includes(`<p class="chat-p">${'&gt;'.repeat(4990)} x</p>`));
  });

  it.each([
    ['# a #', 'a'],
    ['# a ##  ', 'a'],
    ['#  a b  ', 'a b'],
    ['# #', ''],
    ['# a#', 'a'],
    ['# # #', '#'],
    ['#\ta\u2028', 'a'],
  ])('renders the heading %j as %j', (md, text) =>
    assert.equal(renderMarkdown(md), `<h1 class="chat-h chat-h1">${text}</h1>`),
  );
  it.each(['# a\rb', '# a\u2028b  #', '#a'])('renders %j as no heading', (md) =>
    assert.doesNotMatch(renderMarkdown(md), /<h1/),
  );

  it.each([
    '[mail](mailto:a@b.com)',
    '[x](javascript:alert(1))',
    '[x](//a.example)',
    '[x](/page/../api)',
    '[x](/#/settings)',
  ])('leaves the markdown link %s as text, no href', (md) => {
    assert.doesNotMatch(renderMarkdown(md), /<a |href=/);
  });

  it.each([
    ['HTTP://EXAMPLE.COM/x', 'HTTP://EXAMPLE.COM/x'],
    ['http://127.0.0.1:8392/?token=ab&x=1#y', 'http://127.0.0.1:8392/?token=ab&amp;x=1#y'],
    ['https://en.wikipedia.org/wiki/Foo_(bar)', 'https://en.wikipedia.org/wiki/Foo_(bar)'],
    ['https://a.example/x_y_z/', 'https://a.example/x_y_z/'],
    // cut before the Japanese around it
    ['詳細はhttps://example.com/docsを見て', 'https://example.com/docs'],
    ...['。', '、', '」', '）', '』', '】', ' です'].map((tail) => [
      `「https://example.com/a${tail}`,
      'https://example.com/a',
    ]),
    // trailing punctuation and unopened brackets cut off
    ...[
      'https://a.example/b.',
      'https://a.example/b,',
      '(see https://a.example/b)',
      '(see https://a.example/b).',
      '[https://a.example/b]',
      "'https://a.example/b'",
      '"https://a.example/b"',
      '<https://a.example/b>',
      'https://a.example/b?!',
      'https://a.example/b:',
      'https://a.example/b;',
      'https://a.example/b&',
    ].map((md) => [md, 'https://a.example/b']),
  ])('links the bare URL in %s as %s', (md, url) => assert.equal(bare(md), url));

  it.each([
    '`https://a.example/b`',
    '```\nhttps://a.example/b\n```',
    'javascript:alert(1)',
    'data:text/html,x',
    'ftp://a.example',
    'https://',
    'see http:// then',
  ])('links nothing in %j', (md) => assert.doesNotMatch(renderMarkdown(md), /<a /));

  it("links no URL in a markdown link's text", () =>
    assert.equal((renderMarkdown('[https://a.example](https://b.example)').match(/<a /g) ?? []).length, 1));

  it('keeps a bare URL from breaking out of its href', () => {
    const h = renderMarkdown('https://a.example/"onmouseover="alert(1) https://a.example/<img src=x onerror=alert(1)>');
    assert.doesNotMatch(h, /<img|" ?onmouseover=/);
    assert.equal(bare('https://a.example/"x'), 'https://a.example/');
  });

  // CommonMark: a fence closes only on a line of its own character, at least as many, and nothing else
  const inner = 'before\n```python\nx = 1\n```\nafter';
  it.each([
    [
      "takes a list item's indent off its fenced code, its closing line included",
      '- run:\n  ```\n  herdr plugin list\n  ```\n  then',
      ['herdr plugin list'],
    ],
    [
      "takes a list item's indent off its fenced code, its own indent kept",
      '1. a\n   ```sh\n   if x; then\n     y\n   fi\n   ```',
      ['if x; then\n  y\nfi'],
    ],
    ["takes a list item's indent off its fenced code, all of a line indented less", '- a\n  ```\n x\n  ```', ['x']],
    [
      "takes a list item's indent off its fenced code on the list item's own line",
      '- ```sh\n  x\n  ```\n- next',
      ['x'],
    ],
    ['closes a fence as CommonMark does, a shorter fence inside', `\`\`\`\`\n${inner}\n\`\`\`\``, [inner]],
    [
      'closes a fence as CommonMark does, backticks inside tildes',
      '~~~python\nbefore\n```\nx\n```\n~~~',
      ['before\n```\nx\n```'],
    ],
    ['closes a fence as CommonMark does, tildes inside backticks', '```\na\n~~~\nb\n```', ['a\n~~~\nb']],
    [
      'closes a fence as CommonMark does, a fence with an info string inside',
      '```sh\na\n```sh\nb\n```',
      ['a\n```sh\nb'],
    ],
    ['closes a fence as CommonMark does, closed by a longer fence', '````\na\n```\nb\n`````\nc', ['a\n```\nb']],
    ['closes a fence as CommonMark does, never closed', '```\na\n---', ['a\n---']],
    ['closes a fence as CommonMark does, a fence indented 4 more inside', '~~~\na\n    ~~~\nb\n~~~', ['a\n    ~~~\nb']],
    // as fenceRuns reads it for the other readers (posts.ts): not stripped first
    ['closes a fence as CommonMark does, not on a fence line with a NUL', '```\na\n```\u0000\nb', ['a\n```\u0000\nb']],
  ])('%s', (_, md, want) => assert.deepEqual(codes(md), want));

  it('leaves nothing outside a block holding a shorter fence', () =>
    assert.doesNotMatch(renderMarkdown(`\`\`\`\`\n${inner}\n\`\`\`\``), /chat-p/));
});
