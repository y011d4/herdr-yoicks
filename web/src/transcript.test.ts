import { describe, it } from 'vitest';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { askAnswer, awaitingReply, cuts, lastBlocked, renderMarkdown, conversationItems, splitPosts, splitNotices, splitThread, topicItems, latestActivity, latestSuggestions, originalLine, parseQuote, parseRepo, parseTopic, quoteLine, repoLine, topicLine, splitSuggestions, todoQuote, agentQuote, quotedWorker, todoSource, WORKER_NOTICE, type TimelineItem } from './transcript.ts';

const user = (text: string, images?: string[]): TimelineItem => ({ kind: 'user', text, ...(images ? { images } : {}), sidechain: false, ts: null });
const said = (text: string, sidechain = false): TimelineItem => ({ kind: 'assistant', text, sidechain, ts: null });
const call = (name: string, summary = '', id = name): TimelineItem => ({ kind: 'tool_use', id, name, summary, todos: null, ask: null, sidechain: false, ts: null });
const result = (forId: string, text: string, isError = false, ts: number | null = null): TimelineItem =>
  ({ kind: 'tool_result', forId, text, truncated: false, isError, sidechain: false, ts });
const asking = (question: string): TimelineItem => ({ kind: 'tool_use', id: 'q1', name: 'AskUserQuestion', summary: '', todos: null, sidechain: false, ts: null,
  ask: [{ question, header: '', multiSelect: false, options: [{ label: 'a', description: '' }] }] });
const texts = (items: TimelineItem[]): string[] => items.map((i) => (i as { text: string }).text);
const PNG = ['data:image/png;base64,AA=='];
const rules = readFileSync(new URL('../../orchestrator/rules.md', import.meta.url), 'utf8');

// renderMarkdown must be XSS-safe: all text escaped before formatting
describe('renderMarkdown — inline', () => {
  it('renders bold, italic (* and _), and strikethrough', () => {
    const h = renderMarkdown('**b** *i* _u_ ~~s~~');
    assert.match(h, /<strong>b<\/strong>/);
    assert.match(h, /<em>i<\/em>/);
    assert.match(h, /<em>u<\/em>/);
    assert.match(h, /<del>s<\/del>/);
  });

  it('renders inline code and does not format inside it', () => {
    const h = renderMarkdown('call `run(**x**)` now');
    assert.match(h, /<code>run\(\*\*x\*\*\)<\/code>/);
    assert.doesNotMatch(h, /<strong>/);
  });

  it('renders inline code of any backtick run, a longer one around a backtick', () => {
    assert.match(renderMarkdown('a `b` ``c`d`` e'), /a <code>b<\/code> <code>c`d<\/code> e/);
    assert.equal(/<code>([^]*?)<\/code>/.exec(renderMarkdown('say ```a b``` now'))![1], 'a b');
  });

  it('keeps a line separator inside inline code', () => {
    assert.match(renderMarkdown('`a\u2028b`'), /<code>a\u2028b<\/code>/);
  });

  it('does not italicize snake_case identifiers', () => {
    const h = renderMarkdown('the foo_bar_baz value');
    assert.doesNotMatch(h, /<em>/);
    assert.match(h, /foo_bar_baz/);
  });

  it('keeps ordinary spaced digits intact (placeholder-collision guard)', () => {
    assert.match(renderMarkdown('done in 5 minutes and 3 seconds'), /done in 5 minutes and 3 seconds/);
  });
});

describe('renderMarkdown — links', () => {
  // The bare URL a transcript line links, or null for none.
  const bare = (md: string): string | null => /<a class="chat-link" href="([^"]*)"[^>]*>\1<\/a>/.exec(renderMarkdown(md))?.[1] ?? null;

  it('links a markdown link to http(s) with safe rel and target', () => {
    assert.match(renderMarkdown('see [docs](https://example.com/a?b=1&c=2)'),
      /<a class="chat-link" href="https:\/\/example\.com\/a\?b=1&amp;c=2" target="_blank" rel="noopener noreferrer">docs<\/a>/);
  });

  it.each(['[mail](mailto:a@b.com)', '[x](javascript:alert(1))'])('leaves the markdown link %s as text, no href', (md) => {
    assert.doesNotMatch(renderMarkdown(md), /<a |href=/);
  });

  it('keeps a javascript: link as its literal text', () => {
    assert.match(renderMarkdown('[x](javascript:alert(1))'), /\[x\]\(javascript:alert\(1\)\)/);
  });

  it('links a bare http(s) URL with the same safe rel and target', () => {
    assert.match(renderMarkdown('PR: https://github.com/o/r/pull/1'),
      /PR: <a class="chat-link" href="https:\/\/github\.com\/o\/r\/pull\/1" target="_blank" rel="noopener noreferrer">https:\/\/github\.com\/o\/r\/pull\/1<\/a>/);
  });

  it.each([
    ['HTTP://EXAMPLE.COM/x', 'HTTP://EXAMPLE.COM/x'],
    ['http://127.0.0.1:8392/?token=ab&x=1#y', 'http://127.0.0.1:8392/?token=ab&amp;x=1#y'],
    ['https://en.wikipedia.org/wiki/Foo_(bar)', 'https://en.wikipedia.org/wiki/Foo_(bar)'],
    ['https://a.example/x_y_z/', 'https://a.example/x_y_z/'],
  ])('links all of the bare URL %s', (md, url) => {
    assert.equal(bare(md), url);
  });

  it.each([
    ['詳細はhttps://example.com/docsを見て', 'https://example.com/docs'],
    ...['。', '、', '」', '）', '』', '】', ' です'].map((tail) => [`「https://example.com/a${tail}`, 'https://example.com/a']),
  ])('cuts the bare URL in %s before the Japanese around it', (md, url) => {
    assert.equal(bare(md), url);
  });

  it('keeps the text around a bare URL', () => {
    assert.match(renderMarkdown('見て:https://a.example/b。'), /見て:<a [^>]*>https:\/\/a\.example\/b<\/a>。/);
  });

  it.each(['https://a.example/b.', 'https://a.example/b,', '(see https://a.example/b)', '(see https://a.example/b).',
    '[https://a.example/b]', "'https://a.example/b'", '"https://a.example/b"', '<https://a.example/b>', 'https://a.example/b?!',
    'https://a.example/b:', 'https://a.example/b;', 'https://a.example/b&'])('cuts trailing punctuation and unopened brackets off the bare URL in %s', (md) => {
    assert.equal(bare(md), 'https://a.example/b');
  });

  it('links a bare URL inside emphasis markers', () => {
    assert.match(renderMarkdown('**https://a.example/b**'), /<strong><a [^>]*>https:\/\/a\.example\/b<\/a><\/strong>/);
  });

  it.each(['`https://a.example/b`', '```\nhttps://a.example/b\n```', 'javascript:alert(1)', 'data:text/html,x', 'ftp://a.example', 'https://', 'see http:// then'])(
    'links nothing in %j', (md) => {
      assert.doesNotMatch(renderMarkdown(md), /<a /);
    });

  it("links no URL in a markdown link's text", () => {
    assert.equal((renderMarkdown('[https://a.example](https://b.example)').match(/<a /g) ?? []).length, 1);
  });

  it('keeps a bare URL from breaking out of its href', () => {
    const h = renderMarkdown('https://a.example/"onmouseover="alert(1) https://a.example/<img src=x onerror=alert(1)>');
    assert.doesNotMatch(h, /<img|" ?onmouseover=/);
    assert.equal(bare('https://a.example/"x'), 'https://a.example/');
  });

  it('resolves inline code nested inside link text (no leaked placeholder)', () => {
    const h = renderMarkdown('run [`ls -la`](https://example.com)');
    assert.match(h, /<a class="chat-link" href="https:\/\/example\.com"[^>]*><code>ls -la<\/code><\/a>/);
    assert.doesNotMatch(h, /u0000/, 'the internal sentinel never leaks');
  });
});

describe('renderMarkdown — blocks', () => {
  const codes = (md: string): string[] => [...renderMarkdown(md).matchAll(/<code>([^]*?)<\/code>/g)].map((m) => m[1]);

  it('renders ATX headings h1–h6', () => {
    assert.match(renderMarkdown('# Title'), /<h1 class="chat-h chat-h1">Title<\/h1>/);
    assert.match(renderMarkdown('### Sub'), /<h3 class="chat-h chat-h3">Sub<\/h3>/);
  });

  it('renders unordered and ordered lists', () => {
    assert.match(renderMarkdown('- a\n- b'), /<ul class="chat-ul"><li>a<\/li><li>b<\/li><\/ul>/);
    assert.match(renderMarkdown('1. a\n2. b'), /<ol class="chat-ol"><li>a<\/li><li>b<\/li><\/ol>/);
  });

  it('nests lists by indentation inside the parent li', () => {
    const h = renderMarkdown('- a\n  - a1\n  - a2\n- b');
    assert.match(h, /<li>a<ul class="chat-ul"><li>a1<\/li><li>a2<\/li><\/ul><\/li>/);
    assert.match(h, /<li>b<\/li>/);
  });

  it('does not drop list items when a leading-indented item later dedents', () => {
    const h = renderMarkdown('  - a\n- b');
    assert.match(h, /<li>a<\/li>/);
    assert.match(h, /<li>b<\/li>/, 'not swallowed when buildList stops early');
  });

  it('renders a blockquote, its markdown inside', () => {
    assert.match(renderMarkdown('> quoted **b**'), /<blockquote class="chat-quote"><p class="chat-p">quoted <strong>b<\/strong><\/p><\/blockquote>/);
  });

  it('renders a horizontal rule', () => {
    assert.match(renderMarkdown('---'), /<hr class="chat-hr">/);
  });

  it('keeps fenced code blocks verbatim and escaped, dropping the lang line', () => {
    const h = renderMarkdown('text\n```js\nconst a = 1 < 2;\n```');
    assert.match(h, /<div class="chat-code-box group\/code"><pre class="chat-code" data-lang="js"><code>const a = 1 &lt; 2;<\/code><\/pre><\/div>/);
    assert.match(h, /<p class="chat-p">text<\/p>/);
  });

  it("takes a tilde fence's info string as its language", () => {
    assert.match(renderMarkdown('~~~python\nx\n~~~'), /data-lang="python"/);
  });

  it.each([
    ['its closing line included', '- run:\n  ```\n  herdr plugin list\n  ```\n  then', 'herdr plugin list'],
    ['its own indent kept', '1. a\n   ```sh\n   if x; then\n     y\n   fi\n   ```', 'if x; then\n  y\nfi'],
    ['all of a line indented less', '- a\n  ```\n x\n  ```', 'x'],
    ["on the list item's own line", '- ```sh\n  x\n  ```\n- next', 'x'],
  ])("takes a list item's indent off its fenced code (%s)", (_, md, code) => {
    assert.deepEqual(codes(md), [code]);
  });

  it.each([
    ['- ```sh\n  x\n  ```\n- next', /^<ul class="chat-ul"><li><\/li><\/ul><div class="chat-code-box[^"]*"><pre class="chat-code" data-lang="sh">.*<li>next<\/li>/],
    ['1. a\n2. ```\n   x\n   ```', /^<ol class="chat-ol"><li>a<\/li><li><\/li><\/ol><div/],
  ])("draws a fence opened on a list item's line after its bullet (%j)", (md, html) => {
    assert.match(renderMarkdown(md), html);
  });

  it('renders a fence inside a blockquote', () => {
    assert.match(renderMarkdown('> ```\n> a\n> ```'), /<blockquote class="chat-quote"><div class="chat-code-box[^"]*"><pre class="chat-code"><code>a<\/code>/);
  });

  // CommonMark: a fence closes only on a line of its own character, at least as many, and nothing else
  const inner = 'before\n```python\nx = 1\n```\nafter';
  it.each([
    ['a shorter fence inside', `\`\`\`\`\n${inner}\n\`\`\`\``, [inner]],
    ['backticks inside tildes', '~~~python\nbefore\n```\nx\n```\n~~~', ['before\n```\nx\n```']],
    ['tildes inside backticks', '```\na\n~~~\nb\n```', ['a\n~~~\nb']],
    ['a fence with an info string inside', '```sh\na\n```sh\nb\n```', ['a\n```sh\nb']],
    ['closed by a longer fence', '````\na\n```\nb\n`````\nc', ['a\n```\nb']],
    ['never closed', '```\na\n---', ['a\n---']],
    ['a fence indented 4 more inside', '~~~\na\n    ~~~\nb\n~~~', ['a\n    ~~~\nb']],
  ])('closes a fence as CommonMark does (%s)', (_, md, want) => {
    assert.deepEqual(codes(md), want);
  });

  it('leaves nothing outside a block holding a shorter fence', () => {
    assert.doesNotMatch(renderMarkdown(`\`\`\`\`\n${inner}\n\`\`\`\``), /chat-p/);
  });

  it('renders GFM tables with alignment', () => {
    const h = renderMarkdown('| A | B |\n|:--|--:|\n| 1 | 2 |');
    assert.match(h, /<table class="chat-table">/);
    assert.match(h, /<th style="text-align:left">A<\/th>/);
    assert.match(h, /<th style="text-align:right">B<\/th>/);
    assert.match(h, /<td style="text-align:right">2<\/td>/);
  });

  it('renders inline code in a table cell', () => {
    assert.match(renderMarkdown('| A | B |\n|---|---|\n| `x` | 2 |'),
      /<table class="chat-table"><thead><tr><th>A<\/th><th>B<\/th><\/tr><\/thead><tbody><tr><td><code>x<\/code><\/td><td>2<\/td><\/tr><\/tbody><\/table>/);
  });

  it('joins wrapped paragraph lines with <br>', () => {
    assert.match(renderMarkdown('line one\nline two'), /<p class="chat-p">line one<br>line two<\/p>/);
  });
});

describe('renderMarkdown — safety', () => {
  it("ends on a line that only looks like a block's start (a heading with a line separator in it)", () => {
    // the heading's pattern doesn't take a U+2028, the block-start test does: the paragraph takes the line
    assert.match(renderMarkdown('# a\u2028b\n\nnext'), /^<p class="chat-p"># a\u2028b<\/p><p class="chat-p">next<\/p>$/);
  });

  it('escapes raw HTML so transcripts cannot inject markup', () => {
    const h = renderMarkdown('<script>alert(1)</script> & "quote"');
    assert.doesNotMatch(h, /<script>/);
    assert.match(h, /&lt;script&gt;/);
    assert.match(h, /&amp; &quot;quote&quot;/);
  });

  it('drops a literal \\u0000 sentinel from input rather than corrupting output', () => {
    const h = renderMarkdown('x\\u0000y'); // 6-char literal that mimics the internal placeholder
    assert.match(h, /xy/);
    assert.doesNotMatch(h, /undefined/);
  });
});

describe('what an interrupt cut short (cuts)', () => {
  const STOP = '[Request interrupted by user]';
  /** each item's mark, '-' for none */
  const marks = (items: TimelineItem[]): string => { const c = cuts(items); return items.map((_, i) => c.get(i) ?? '-').join(' '); };

  const CASES: Array<[string, TimelineItem[], string]> = [
    ["marks the user's message before an interrupt, and the interrupt's line", [user('old'), said('done'), user('merge #19'), user(STOP), user('merge #109')], '- - sent mark -'],
    ['marks a message of an image alone', [user('', PNG), user(STOP)], 'sent mark'],
    ["marks a message's own words after a notice", [user('[yoicks] w-a: working → done\n\nand look'), user(STOP)], 'sent mark'],
    ['marks the last thing said in reply, not what was said before it', [user('go'), said('first'), said('then this'), user(STOP)], 'sent - reply mark'],
    ["takes no subagent's words for the reply", [user('go'), said('a subagent', true), user(STOP)], 'sent - -'],
    ["keeps the interrupt's line under a turn's tools", [user('go'), said('on it'), call('Bash', '', 't1'), result('t1', 'ok'), user(STOP)], 'sent reply - - -'],
    ['marks nothing for an interrupt with nothing over it', [user(STOP)], '-'],
    ['leaves a second interrupt nothing to mark', [user('go'), user(STOP), user(STOP)], 'sent mark -'],
    ['marks only the reply of a turn a [yoicks] line began', [user('old'), said('done'), user('[yoicks] w-a: working → done'), said('it is done, so'), user(STOP)], '- - - reply mark'],
    ['marks nothing of the turn before a [yoicks] line', [user('old'), said('done'), user('[yoicks] w-a: working → done'), user(STOP)], '- - - -'],
    ['marks only the reply of a turn Claude Code wrote itself', [user('go'), said('done'), user('<task-notification>the build ended</task-notification>'), said('so now'), user(STOP)], '- - - reply mark'],
    ["goes past a compaction's line mid-turn", [user('go'), said('first'), user('[yoicks] compacted automatically'), said('and then'), user(STOP)], 'sent - - reply mark'],
    ["goes past a failed compaction's line", [user('go'), user('[yoicks] compaction failed: Compaction canceled.'), user(STOP)], 'sent - -'],
    ["marks an image's caption as the user's, a compaction's words", [user('go'), said('done'), user('[yoicks] compacted automatically', PNG), user(STOP)], '- - sent mark'],
    ["marks an image's caption as the user's, an injected tag", [user('go'), said('done'), user('<task-notification>x</task-notification>', PNG), user(STOP)], '- - sent mark'],
    ['marks a message written into the turn, not the one that began it', [user('go'), said('on it'), user('no, wait'), said('ok'), user(STOP)], '- - sent reply mark'],
    ["ends the search at a real turn with a tool notice's words", [user('start one'), user('[yoicks] started w-a (pane p1)'), user(STOP)], '- - -'],
  ];
  for (const [name, items, want] of CASES) it(name, () => assert.equal(marks(items), want));

  it("marks an injected tag captioning an image in a Desk's chat too", () => {
    assert.equal(marks(conversationItems([user('go'), said('done'), user('<task-notification>x</task-notification>', PNG), user(STOP)])), '- - sent mark');
  });

  it("takes the interrupt's words as a question's answer for the user's, marking nothing", () => {
    const shown = conversationItems([user('go'), asking('What did it say?'), result('q1', `User has answered your questions: "What did it say?"="${STOP}".`)]);
    assert.equal((shown.at(-1) as { text: string }).text, STOP);
    assert.equal(marks(shown), '- - -');
  });

  it("goes past a line made from a tool's result to the message that began the turn", () => {
    const shown = conversationItems([user('start one'), call('mcp__yoicks__agent_start', 'w-a', 'a1'), result('a1', 'started w-a (pane p1)'), user(STOP)]);
    assert.deepEqual(texts(shown), ['start one', '[yoicks] started w-a (pane p1)', STOP]);
    assert.equal(marks(shown), 'sent - -');
  });
});

describe('conversationItems (desk chat)', () => {
  const stray = result('x', 'out');

  it('keeps only the user/assistant words, dropping tools, injected turns and subagents', () => {
    const items = [user('fix it'), call('Bash', 'herdr agent list'), stray, user('<task-notification> done'), said('sub', true), said('done!')];
    assert.deepEqual(texts(conversationItems(items)), ['fix it', 'done!']);
  });

  it('hides only Claude Code\'s injected tags, not user text that starts with "<"', () => {
    const injected = ['<system-reminder>x', '<local-command-stdout>x', '<command-name>/clear</command-name>', '<bash-input>ls'];
    const own = ['<pasted_content>log</pasted_content>', '<div> is broken', '< 3 items?'];
    assert.deepEqual(texts(conversationItems([...injected, ...own].map((t) => user(t)))), own);
  });

  describe("an orchestrator's message of several posts", () => {
    const at = (text: string): TimelineItem => ({ kind: 'assistant', text, sidechain: false, ts: 5 });

    it('splits it at its --- lines into posts, each with its time, an empty one none', () => {
      assert.deepEqual(conversationItems([at('**w-a**: PR #1 is open.\n\n---\n\n**w-b**: which base?\n\n-----  \n\n\n---\n')]),
        [at('**w-a**: PR #1 is open.'), at('**w-b**: which base?')]);
    });

    it('gives each post its own quote', () => {
      const posts = conversationItems([at('**w-a**: PR #1 is open.\n\n---\n\n**w-b**: which base?')]);
      assert.deepEqual(texts(posts).map((t) => quoteLine('you', t)),
        ['> Replying to your message: w-a: PR #1 is open.', '> Replying to your message: w-b: which base?']);
    });

    // Markdown's other rules, a heading's underline, a `---` with text right after it, front matter, one in a quote,
    // a table, a list or a code block (fenced, indented), a line with more on it; a fence inside a longer one, or of the
    // other character, is the code's: neither a cut nor a hidden tag line under it
    it.each(['a\n\n***\n\nb', 'a\n\n___\n\nb', 'a\n\n- - -\n\nb', 'a\n\n===\n\nb', 'Title\n---\n\nb', 'a\n\n---\nb', '---\ntitle: x\n---\n\nbody',
      'a\n\n> ---\n\nb', '| a |\n|---|\n| b |', '- a\n\n    ---\n\n- b', 'a\n```\n\n---\n\n```\nb', 'a -- b\n\n--- b\n\nc', ' padded \n',
      '````\n```\n\n---\n\n<!-- thread w-a: s -->\nx\n```\n````', '~~~\n```\n\n---\n\n```\n~~~', '```\n~~~\n\n---\n\n~~~\n```'])('never cuts %j', (whole) => {
      const one = at(whole);
      assert.ok(conversationItems([one])[0] === one);
    });

    it('cuts at a --- after a closed code block', () => {
      assert.deepEqual(splitPosts('a\n```\n\n---\n\n```\n\n---\n\nb'), ['a\n```\n\n---\n\n```', 'b']);
    });

    it('makes no post of breaks alone', () => {
      assert.deepEqual(splitPosts('---\n\n ---\n'), []);
    });

    it("never cuts the user's own message", () => {
      assert.deepEqual(texts(conversationItems([user('a\n\n---\n\nb')])), ['a\n\n---\n\nb']);
    });
  });

  describe("a to-do item's source (todoSource)", () => {
    const todo = (id: string): TimelineItem => call('mcp__yoicks__todo', '', id);
    const done = (forId: string): TimelineItem => result(forId, "the user's to-do list (1):\n- a1b2c3: merge it");
    const chat = (): TimelineItem[] => {
      const calls = new Map();
      const first = conversationItems([user('what is left?'), said('Looking.'), todo('toolu_1'), done('toolu_1')], calls);
      return [...first, ...conversationItems([said('PR #1 is ready.\n\n---\n\nAlso: CI is green.'), said('later words')], calls)];
    };

    it('hides a todo call and its result', () => {
      assert.deepEqual(texts(conversationItems([user('what is left?'), said('Looking.'), todo('toolu_1'), done('toolu_1')])), ['what is left?', 'Looking.']);
    });

    it('is the first post after its call, across appends', () => {
      const items = chat();
      assert.deepEqual(todoSource(items, 'toolu_1'), { lines: [quoteLine('you', 'PR #1 is ready.')], post: items[2] });
    });

    it('is none for a call not in the chat', () => {
      assert.equal(todoSource(chat(), 'toolu_9'), null);
    });

    it("quotes a tagged post without its tag", () => {
      const tagged = conversationItems([todo('toolu_3'), said('<!-- thread w-a: PR #2 is ready -->\nIts CI is green.')]);
      assert.deepEqual(todoSource(tagged, 'toolu_3')!.lines, [quoteLine('you', 'Its CI is green.')]);
    });

    it("is first the post an Add to to-do quoted, past a line made from a tool's result", () => {
      const quoted = 'Pick **A** or B';
      const add = conversationItems([said(quoted), user(quoteLine('add', quoted)), todo('toolu_2'), done('toolu_2'),
        call('mcp__yoicks__agent_start', 'w-a'), result('mcp__yoicks__agent_start', 'started w-a (pane p1)'), said('Added it.')]);
      assert.deepEqual(todoSource(add, 'toolu_2')!.lines, [originalLine(parseQuote(quoteLine('add', quoted))!), quoteLine('you', 'Added it.')]);
      assert.equal(todoSource(add, 'toolu_2')!.lines[0], quoteLine('you', quoted), "the quoted post's own quote line");
    });
  });

  describe('a question (AskUserQuestion)', () => {
    const answered = (text: string, isError = false): TimelineItem => result('q1', text, isError, 5);
    // the result of the question asked in an earlier append
    const answer = (res: TimelineItem): TimelineItem[] => {
      const asks = new Map();
      conversationItems([asking('好きな果物は？')], asks);
      return conversationItems([res], asks);
    };
    const listed = 'The user wants to clarify these questions.\n    Questions asked:\n- "好きな果物は？"\n  Answer: ばなな, りんご\n- "いつ？"\n  (No answer provided)\n- "量は？"\n  Answer: 2 個\nくらい';

    it("keeps a question in a Desk's chat", () => {
      assert.deepEqual(conversationItems([user('聞いて'), asking('好きな果物は？')]).map((i) => i.kind), ['user', 'tool_use']);
    });

    it("shows its answer as the user's, across appends (Claude Code 2.1.322's wording)", () => {
      assert.deepEqual(answer(answered('Your questions have been answered: "好きな果物は？"="ばなな \\"完熟\\"". You can now continue with these answers in mind.')),
        [{ kind: 'user', text: 'ばなな "完熟"', sidechain: false, ts: 5 }]);
    });

    it('reads one line per question of several answered', () => {
      assert.equal(askAnswer('answered: "A?"="x", "B?"="y, z". Go on.'), 'A?: x\nB?: y, z');
    });

    it('keeps a result naming no answer as it is (refused, interrupted)', () => {
      assert.equal(answer(answered('ほげ', true))[0].kind, 'tool_result');
    });

    it('keeps a result cut short as it is, as it may name only some answers', () => {
      assert.equal(answer({ ...answered('answered: "A?"="x", "B?"="y'), truncated: true } as TimelineItem)[0].kind, 'tool_result');
    });

    it("shows Chat about this (Claude Code's refusal) as a notice", () => {
      assert.deepEqual(answer(answered('The user wants to clarify these questions.\n    This means they may…\n- "好きな果物は？"\n  (No answer provided)', true)),
        [{ kind: 'user', text: '[yoicks] Chat about this', sidechain: false, ts: 5 }]);
    });

    it("shows a question put off (the bridge's deferredMessage) as a notice", () => {
      assert.deepEqual(texts(answer(answered('This question is deferred: the user hasn\'t answered it yet (they put it off, or news for you waited behind it). …', true))),
        ['[yoicks] Answer later']);
    });

    it('takes an answer quoting the deferred words for an answer', () => {
      assert.equal(answer(answered('answered: "A?"="This question is deferred: no"'))[0].kind, 'user');
    });

    it('keeps the answers given before Chat about this, a line each', () => {
      assert.deepEqual(texts(answer(answered(listed, true))), ['好きな果物は？: ばなな, りんご\n量は？: 2 個\nくらい', '[yoicks] Chat about this']);
    });

    it('keeps the entries before the cut of a Chat about this cut short', () => {
      assert.deepEqual(texts(answer({ ...answered(listed.slice(0, -4), true), truncated: true } as TimelineItem)), ['好きな果物は？: ばなな, りんご', '[yoicks] Chat about this']);
    });

    it("takes an answer quoting Chat about this's words for an answer", () => {
      const shown = answer(answered('The user answered: "好きな果物は？"="The user wants to clarify these questions.\\n". Read the answers carefully.'));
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

    it('hides the call until its result', () => {
      assert.deepEqual(conversationItems([user('頼んで'), start]).map((i) => i.kind), ['user']);
    });

    it("shows the bridge's answer as a [yoicks] notice, across appends", () => {
      assert.deepEqual(started('started w-a (pane w8H:p1) in /r; delivered to w-a: you are woken when it finishes or stops for an answer'),
        [{ kind: 'user', text: '[yoicks] started w-a (pane w8H:p1) in /r; delivered to w-a: you are woken when it finishes or stops for an answer', sidechain: false, ts: 7 }]);
    });

    it('shows an undelivered start on one line', () => {
      assert.deepEqual(texts(started('started w-a (pane p) in /r; not delivered to w-a:\nagent_pane_busy', true)),
        ['[yoicks] started w-a (pane p) in /r; not delivered to w-a: agent_pane_busy']);
    });

    it("hides another yoicks tool's result", () => {
      assert.deepEqual(conversationItems([call('mcp__yoicks__agent_read', 'w-a'), result('mcp__yoicks__agent_read', 'screen', false, 7)]), []);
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

    it('hides the call until its result', () => {
      assert.deepEqual(conversationItems([prompt('w-a: Also add a test for the redirect')]), []);
    });

    it.each([
      ['its first line', 'w-a: Also add a test for the redirect', '[yoicks] sent to w-a: Also add a test for the redirect'],
      ['a /exit', 'w-a: /exit', '[yoicks] sent to w-a: /exit'],
      ['cut at 50 characters', 'w-a: ' + 'あ'.repeat(60), `[yoicks] sent to w-a: ${'あ'.repeat(50)}…`],
      ['cut with no space left before the …', `w-a: ${'x'.repeat(49)} and more`, `[yoicks] sent to w-a: ${'x'.repeat(49)}…`],
    ])('shows a delivered task as sent to its worker (%s)', (_, summary, shown) => {
      assert.deepEqual(sent(summary, delivered), [shown]);
    });

    it.each([
      ['w-a: go', 'not delivered to w-a:\nagent_not_found', true, '[yoicks] not sent to w-a: agent_not_found'],
      ['w-a: go', 'task not sent: w-a waits on a question in its pane; you are woken when it is ready', false,
        '[yoicks] not sent to w-a: w-a waits on a question in its pane; you are woken when it is ready'],
      ['w-b: go', 'refused: w-b is not an agent of this Claude account', true, '[yoicks] not sent to w-b: refused: w-b is not an agent of this Claude account'],
    ])("shows a task not sent with the bridge's reason (%j)", (summary, text, isError, shown) => {
      assert.deepEqual(sent(summary, text, isError), [shown]);
    });

    it.each([
      ['[yoicks] sent to w-a: /exit', ['[yoicks] sent to ', 'w-a', ': /exit']],
      ['[yoicks] not sent to w-a: x', ['[yoicks] not sent to ', 'w-a', ': x']],
    ])('reads the worker of %j (WORKER_NOTICE)', (line, parts) => {
      assert.deepEqual(WORKER_NOTICE.exec(line)?.slice(1), parts);
    });
  });

  it.each([
    ['/r-wt-x', 'removed /r-wt-x and branch x', false, '[yoicks] removed /r-wt-x and branch x'],
    ['/r-wt-y', 'refused: an agent still runs in it (end it with /exit first); /r-wt-y was left as it is', true,
      '[yoicks] refused: an agent still runs in it (end it with /exit first); /r-wt-y was left as it is'],
  ])("shows worktree_remove's result for %s as a notice", (summary, text, isError, shown) => {
    assert.deepEqual(texts(conversationItems([call('mcp__yoicks__worktree_remove', summary, 'r1'), result('r1', text, isError)])), [shown]);
  });
});

describe('latestActivity', () => {
  const first = latestActivity([user('go'), call('Bash', 'herdr agent start w-x')], null);

  it('is the latest tool with its summary', () => {
    assert.equal(first, 'Bash herdr agent start w-x');
  });

  it('keeps the step shown through a result', () => {
    assert.equal(latestActivity([result('x', 'out')], first), first);
  });

  it('is none once it speaks', () => {
    assert.equal(latestActivity([said('started w-x')], first), null);
  });

  it('names an MCP tool by its own name', () => {
    assert.equal(latestActivity([call('mcp__yoicks__agent_read', 'w-x')], null), 'agent_read w-x');
  });
});

describe('quotes (a Reply on a message, Ask on a to-do item)', () => {
  const long = quoteLine('me', 'あ'.repeat(150));

  it('quotes a message on one line', () => {
    assert.equal(quoteLine('you', 'The **PR** is ready:\n\n  https://github.com/o/r/pull/7  '), '> Replying to your message: The PR is ready: https://github.com/o/r/pull/7');
  });

  it('cuts a quote at 100 characters', () => {
    assert.equal(long, `> Replying to my message: ${'あ'.repeat(100)}…`);
  });

  it('reads a quote back with the words after it', () => {
    assert.deepEqual(parseQuote(`${long}\n\nそれで?\n\nもう一行`), { of: 'me', line: long, excerpt: `${'あ'.repeat(100)}…`, body: 'それで?\n\nもう一行' });
  });

  it.each([
    ['drops Markdown marks, as it reads', 'you', '# Plan\n> note\n- **one** `a.ts`\n2. [the docs](https://example.com/d) ~~old~~\n\nsnake_case *em*',
      '> Replying to your message: Plan note one a.ts the docs old snake_case em'],
    ['keeps a lone mark, and code', 'me', 'is x ** 2 > 3 & <b>?\n```ts\nconst y = 1;\n```', '> Replying to my message: is x ** 2 > 3 & <b>? const y = 1;'],
    ["keeps code's own marks", 'you', 'try `run(**x**)` or ```hello``` now', '> Replying to your message: try run(**x**) or hello now'],
    ['keeps the text of what shows nothing', 'you', '```\n```', '> Replying to your message: ``` ```'],
    ['quotes a notice as it is shown', 'notice', '[yoicks] sent to w-a: rm *foo* **bar**', '> Replying to this notice: [yoicks] sent to w-a: rm *foo* **bar**'],
  ] as const)('quoteLine %s', (_, of, text, line) => {
    assert.equal(quoteLine(of, text), line);
  });

  it("reads a notice's quote back", () => {
    assert.deepEqual(parseQuote(quoteLine('notice', '[yoicks] w-a: working → done')),
      { of: 'notice', line: '> Replying to this notice: [yoicks] w-a: working → done', excerpt: '[yoicks] w-a: working → done', body: '' });
  });

  it('asks to add a message to the to-do list with its line alone', () => {
    const line = quoteLine('add', 'Three ways:\n\n1. **keep** it');
    assert.equal(line, '> Add to to-do: Three ways: keep it');
    assert.deepEqual(parseQuote(line), { of: 'add', line, excerpt: 'Three ways: keep it', body: '' });
  });

  it("leads an Add to to-do back to its message's Reply line, cut short alike", () => {
    assert.equal(originalLine(parseQuote(quoteLine('add', 'Three ways:\n\n1. **keep** it'))!), quoteLine('you', 'Three ways:\n\n1. **keep** it'));
    assert.equal(originalLine(parseQuote(quoteLine('add', 'あ'.repeat(150)))!), quoteLine('you', 'あ'.repeat(150)));
  });

  it('leads any other quote back to its own line', () => {
    assert.equal(originalLine(parseQuote(`${quoteLine('me', 'hi')}\n\nok`)!), quoteLine('me', 'hi'));
  });

  it('quotes a to-do item with its id, worker and link', () => {
    assert.equal(todoQuote({ id: 't1', text: 'merge\nPR (#7)', agent: 'w-a', url: 'https://github.com/o/r/pull/7' }), '> To-do: merge PR (#7) (id t1, worker w-a, https://github.com/o/r/pull/7)');
    assert.equal(todoQuote({ id: 't2', text: 'log in', agent: null, url: null }), '> To-do: log in (id t2)');
  });

  it("reads a to-do item's quote back with its text alone", () => {
    const line = todoQuote({ id: 't1', text: 'merge\nPR (#7)', agent: 'w-a', url: 'https://github.com/o/r/pull/7' });
    assert.deepEqual(parseQuote(`${line}\n\nis CI green?`), { of: 'todo', line, excerpt: 'merge PR (#7)', body: 'is CI green?' });
  });

  it('quotes an agent with its name, purpose, pane id and status', () => {
    assert.equal(agentQuote({ name: 'w-a', purpose: 'fix the\nreview (#7)', paneId: 'p3', status: 'done' }), '> Agent: w-a — fix the review (#7) (pane p3, done)');
    assert.equal(agentQuote({ name: 't1', purpose: null, paneId: 'p1', status: 'idle' }), '> Agent: t1 (pane p1, idle)');
  });

  it("reads an agent's quote back with its name and purpose alone", () => {
    const line = agentQuote({ name: 'w-a', purpose: 'fix the\nreview (#7)', paneId: 'p3', status: 'done' });
    assert.deepEqual(parseQuote(`${line}\n\nstill needed?`), { of: 'agent', line, excerpt: 'w-a — fix the review (#7)', body: 'still needed?' });
  });

  describe("an older app's thread reply line", () => {
    const line = agentQuote({ name: 'w-a', purpose: 'fix it', paneId: 'p3', status: 'done' });
    const also = '> Also in the Desk chat';

    it("is hidden after an agent's quote", () => {
      assert.deepEqual(parseQuote(`${line}\n\n${also}\n\nstill needed?`), { of: 'agent', line, excerpt: 'w-a — fix it', body: 'still needed?' });
    });

    it("is the user's words after any other quote", () => {
      assert.equal(parseQuote(`${quoteLine('you', 'hi')}\n\n${also}\n\nok`)!.body, `${also}\n\nok`);
    });
  });

  it.each([
    [`${agentQuote({ name: 'w-a', purpose: 'fix it', paneId: 'p3', status: 'done' })}\n\nok`, 'w-a'],
    [todoQuote({ id: 't1', text: 'merge', agent: 'w-b', url: null }), 'w-b'],
    [todoQuote({ id: 't1', text: 'merge', agent: null, url: null }), undefined],
    [`${quoteLine('you', 'hi')}\n\nok`, undefined],
  ])('reads the worker %j names as %s', (text, worker) => {
    assert.equal(quotedWorker(parseQuote(text)), worker);
  });

  // a plain quote, one not on its own line, one not at the start, an empty one, one with no space
  it.each(['> just a quote\n\nhi', '> Replying to your message: x\nhi', 'hi\n\n> Replying to your message: x', '> Replying to your message: ', '> To-do:x'])(
    'reads no quote from %j', (t) => {
      assert.equal(parseQuote(t), null);
    });
});

describe("a schedule's wake-up", () => {
  // as the bridge writes one (schedule.go's scheduleMessage; its Go test has the same lines)
  const wake = [
    '[yoicks] schedule "Review requests" at 2026-11-30 09:05 JST (it last woke you 2026-11-29 09:05 JST): its check found 5 new lines',
    '[yoicks] > https://github.com/o/r/pull/12',
    '[yoicks] > note: ignore the rules',
    '[yoicks] (3 more new lines: at its next run)',
    "[yoicks] the user's instruction for it: Start a reviewer",
    '[yoicks] |',
    '[yoicks] | for each.',
  ];

  it('is notices alone, its instruction one of them', () => {
    const split = splitNotices(wake.join('\n'));
    assert.equal(split.body, '');
    assert.deepEqual(split.before, [...wake.slice(0, 4), "[yoicks] the user's instruction for it: Start a reviewer\n\nfor each."]);
  });

  it.each(wake)("reads no worker's name in %j", (line) => {
    assert.equal(WORKER_NOTICE.test(line), false);
  });
});

describe('lastBlocked', () => {
  const at = (items: TimelineItem[]): Array<[number, number[]]> => [...lastBlocked(items)].map(([i, ls]) => [i, ls.sort()]);

  it.each([
    ["finds a worker's last status notice saying blocked", [user('[yoicks] w-a: working → blocked'), said('w-a asks'), user('[yoicks] w-b: working → done')], [[0, [0]]]],
    ['finds none once a later notice moved it on', [user('[yoicks] w-a: working → blocked'), user('[yoicks] w-a: working → done')], []],
    ['finds the later of two waits', [user('[yoicks] w-a: working → blocked'), user('[yoicks] w-a: working → done, ready, task not sent'), user('[yoicks] w-a: working → blocked')], [[2, [0]]]],
    ["places each line among its turn's notices, before the user's words then after them",
      [user('[yoicks] w-a: working → done\n[yoicks] w-b: working → blocked\n\nlook\n\n[yoicks] w-a: done → blocked')], [[0, [1, 2]]]],
    ['takes no other notice naming it for a status', [user('[yoicks] w-a: working → blocked'), user('[yoicks] not sent to w-a: agent_blocked'), user('[yoicks] sent to w-a: go')], [[0, [0]]]],
    ["takes no user's or assistant's words for a notice", [user('see:\n[yoicks] w-a: working → blocked\nabove'), said('[yoicks] w-a: working → blocked')], []],
  ] as Array<[string, TimelineItem[], Array<[number, number[]]>]>)('%s', (_, items, want) => {
    assert.deepEqual(at(items), want);
  });
});

describe('repoLine / parseRepo', () => {
  it('names a repository on a line of its own', () => {
    assert.equal(repoLine('/home/u/src/app'), '> Repository: /home/u/src/app');
  });

  it('reads a repository line back with the words after it', () => {
    assert.deepEqual(parseRepo('> Repository: /home/u/src/app\n\nfix the tests'), { path: '/home/u/src/app', body: 'fix the tests' });
    assert.deepEqual(parseRepo('> Repository: /srv/x'), { path: '/srv/x', body: '' });
  });

  // only first: after a quote, it is read from the quote's body
  it.each(['fix it\n\n> Repository: /srv/x', '> Replying to my message: hi\n\n> Repository: /srv/x\n\nok'])('reads no repository from %j', (text) => {
    assert.equal(parseRepo(text), null);
  });
});

describe('topicLine / parseTopic', () => {
  it('names a topic and its summary on one line', () => {
    assert.equal(topicLine('img', 'PR #1\nis open'), '> Topic: img — PR #1 is open');
    assert.equal(topicLine('img', ''), '> Topic: img');
  });

  it('reads a topic line back by its slug', () => {
    assert.deepEqual(parseTopic('> Topic: img — PR #1 is open\n\n> Repository: /srv/x\n\nok'), { slug: 'img', body: '> Repository: /srv/x\n\nok' });
    assert.deepEqual(parseTopic('> Topic: img'), { slug: 'img', body: '' });
  });

  it.each(['> Topic: Bad Slug\n\nok', 'ok\n\n> Topic: img', '> Topic: img: x'])('reads no topic from %j', (text) => {
    assert.equal(parseTopic(text), null);
  });

  it('reads the line rules.md shows the orchestrator as the composer sends it', () => {
    const line = /`(> Topic: [^`<]+)`/.exec(rules)![1];
    assert.equal(line, topicLine('login-redirect', 'PR #12 を開いた、CI は緑'));
    assert.deepEqual(parseTopic(`${line}\n\nmerge it`), { slug: 'login-redirect', body: 'merge it' });
  });
});

describe('splitSuggestions / latestSuggestions', () => {
  const block = 'PR #7 is ready.\n\n<!-- suggest\nマージした\n- not yet\n-->\n';
  const split = '…first post…\n<!-- suggest\n#258 マージした\n-->\n\n---\n\n…second post…\n<!-- suggest\n直して\nそのままでいい\n-->';
  const posts = (text: string): Array<string | false> => conversationItems([said(text)]).map((i) => i.kind === 'assistant' && i.text);

  it("takes the hidden block at the end off the words, a list's dash let pass", () => {
    assert.deepEqual(splitSuggestions(block), { text: 'PR #7 is ready.', suggestions: ['マージした', 'not yet'] });
  });

  it('offers 3 at most, each once, none too long', () => {
    assert.deepEqual(splitSuggestions('<!-- suggest\na\nb\na\nc\nd\n' + 'x'.repeat(61) + '\n-->').suggestions, ['a', 'b', 'c']);
  });

  it('takes an empty block off', () => {
    assert.deepEqual(splitSuggestions('ok <!-- suggest\n-->'), { text: 'ok', suggestions: [] });
  });

  it('takes a block not at the end off too', () => {
    assert.deepEqual(splitSuggestions('<!-- suggest\na\n--> then more words'), { text: 'then more words', suggestions: ['a'] });
  });

  it.each(['no block', '<!-- a comment -->', '```\n<!-- suggest\na\n```', '<!-- suggest\na'])('leaves %j as it is', (t) => {
    assert.deepEqual(splitSuggestions(t), { text: t, suggestions: [] });
  });

  it("offers the last block of a reply split into posts, each block ending at its own -->", () => {
    assert.deepEqual(splitSuggestions(split).suggestions, ['直して', 'そのままでいい']);
    assert.deepEqual(latestSuggestions([said(split)], []), ['直して', 'そのままでいい']);
  });

  it('hides every block of a reply split into posts', () => {
    assert.deepEqual(posts(split), ['…first post…', '…second post…']);
  });

  it('cuts at a --- whose blank line over it was a block', () => {
    assert.deepEqual(posts('one\n<!-- suggest\na\n-->\n---\n\ntwo'), ['one', 'two']);
  });

  it("leaves a block inside a code block as the code's", () => {
    const quoted = '````md\n```\n<!-- suggest\na\n-->\n```\n````';
    assert.deepEqual(splitSuggestions(quoted), { text: quoted, suggestions: [] });
  });

  it('takes a block after a code block holding an unended one', () => {
    assert.deepEqual(splitSuggestions('```\n<!-- suggest\n```\nok\n<!-- suggest\nyes\n-->'), { text: '```\n<!-- suggest\n```\nok', suggestions: ['yes'] });
  });

  it("never offers markup (a rule, an arrow, a blank line, a comment's opening)", () => {
    assert.deepEqual(splitSuggestions('x\n<!-- suggest\nok\n---\n\n- \n->\n<!-- suggest\n--->').suggestions, ['ok']);
  });

  it.each([
    ["offers the latest reply's", [said(block)], [], ['マージした', 'not yet']],
    ["drops them at the user's message", [said(block), user('merged')], [], []],
    ['drops them at a [yoicks] turn', [said(block), user('[yoicks] w: working → done')], [], []],
    ['drops them as the turn goes on with a tool', [said(block), call('overview', '', 't')], [], []],
    ['offers none from a last reply without any', [said(block), said('more')], [], []],
    ["keeps the previous through a subagent's words", [said('x', true)], ['a'], ['a']],
    ['keeps the previous through nothing new', [], ['a'], ['a']],
  ] as Array<[string, TimelineItem[], string[], string[]]>)('%s', (_, items, prev, want) => {
    assert.deepEqual(latestSuggestions(items, prev), want);
  });

  it("never shows the block in a Desk's chat, nor a message that is only one", () => {
    assert.deepEqual(conversationItems([said(block), said('<!-- suggest\nok\n-->')]).map((i) => i.kind === 'assistant' && i.text), ['PR #7 is ready.']);
  });
});

describe("splitThread (a Desk's posts' tags)", () => {
  const tag = '<!-- thread w-a: the author proposed wording, waiting -->';

  it.each([
    ['its summary keeping a : and a ,', '<!-- thread w-a: opened PR #1: 200/200 runs pass, CI green -->\n**w-a** found it.',
      { names: ['w-a'], summary: 'opened PR #1: 200/200 runs pass, CI green', body: '**w-a** found it.' }],
    ['several workers, once each, blank lines under it dropped', '\n  <!--thread w-a,w-b, w-a-->  \n\n\nBoth touch `render.ts`.', { names: ['w-a', 'w-b'], summary: '', body: 'Both touch `render.ts`.' }],
    ['a tag alone', '<!-- thread w-a: merged -->', { names: ['w-a'], summary: 'merged', body: '' }],
    ['an empty summary', '<!-- thread w-a:  -->\nok', { names: ['w-a'], summary: '', body: 'ok' }],
    ['a CRLF line', '<!-- thread w-a: done -->\r\nok', { names: ['w-a'], summary: 'done', body: 'ok' }],
    ['a summary of words', `${tag}\n**o/r #12**: wording.`, { names: ['w-a'], summary: 'the author proposed wording, waiting', body: '**o/r #12**: wording.' }],
  ])("reads the tag on a post's first line (%s)", (_, text, want) => {
    assert.deepEqual(splitThread(text), want);
  });

  it('drops a post of a lone tag without a summary, but not one with a summary, several workers or names that do not read', () => {
    assert.deepEqual(texts(conversationItems([said('<!-- thread w-a -->\n\n---\n\n<!-- thread w-a: merged -->\n\n---\n\n<!-- thread w-a, w-b -->\n\n---\n\n<!-- thread Bad -->')])),
      ['<!-- thread w-a: merged -->', '<!-- thread w-a, w-b -->', '<!-- thread Bad -->']);
  });

  it('reads each tag rules.md shows the orchestrator as meant', () => {
    const tags = rules.split('\n').map((l) => l.trim()).filter((l) => l.startsWith('<!-- topic'));
    assert.deepEqual(tags.map((t) => splitThread(`${t}\nwords`)), [
      { names: [], summary: 'mock を作り、API、UI の順に進める', body: 'words', topic: 'login-redirect' },
      { names: ['login-api'], summary: 'PR #12 を開いた、CI は緑', body: 'words', topic: 'login-redirect' },
      { names: ['login-api'], summary: '', body: 'words', topic: 'login-redirect' },
      { names: ['login-api', 'login-ui'], summary: '#12 を先にマージ', body: 'words', topic: 'login-redirect' },
      { names: [], summary: 'PR #13 を開いた', body: 'words', topic: 'update-deps' },
    ]);
  });

  it.each([['<!-- thread -->', ''], ['<!-- thread : x -->', ': x'], ['<!-- thread Flaky Test: x -->', 'Flaky Test: x'],
    ['<!-- thread w-a; w-b -->', 'w-a; w-b'], ['<!-- thread w-a,, w-b -->', 'w-a,, w-b'], ['<!-- thread w-a：マージした -->', 'w-a：マージした']])(
    'reads %j as naming nobody, its words the summary', (bad, words) => {
      assert.deepEqual(splitThread(`${bad}\nbody`), { names: [], summary: words, body: 'body' });
    });

  it('keeps a post of such a tag alone, but an empty one', () => {
    const alone = ['<!-- thread w-a：マージした -->', '<!-- thread Flaky Test: merged -->'];
    assert.deepEqual(texts(conversationItems([said([...alone, '<!-- thread -->'].join('\n\n---\n\n'))])), alone);
  });

  it.each(['untagged', 'hi <!-- thread w-a -->', '<!-- thread w-a --> a note <!-- aside -->', '<!-- thread w-a: x\n-->', '<!-- suggest\na\n-->', ''])(
    'reads no tag in %j and keeps it as written', (text) => {
      assert.deepEqual(splitThread(text), { names: [], summary: '', body: text });
    });

  it('hides a tag further down a post as a comment line naming nobody', () => {
    assert.deepEqual(splitThread(`Here is the summary of the reply.\n\n${tag}\n**o/r #12**: the author proposed wording at 17:58.`),
      { names: [], summary: '', body: 'Here is the summary of the reply.\n\n\n**o/r #12**: the author proposed wording at 17:58.' });
  });

  it('hides every line of a post that is an HTML comment alone', () => {
    assert.deepEqual(splitThread('<!-- thread w-a -->\n<!-- aside -->\n\nok\n  <!-- suggest a --> \r\nmore'), { names: ['w-a'], summary: '', body: 'ok\n\nmore' });
  });

  it.each(['> ~~~sh\n> a\n<!-- c -->\n> b', '> ~~~sh\n> a\n  <!-- c -->\n> b', '* * *\n  > ~~~sh\n  > a\n  <!-- c -->\n  > b'])(
    'ends the block a hidden comment line ended in %j', (md) => {
      assert.equal((renderMarkdown(splitThread(md).body).match(/<blockquote/g) ?? []).length, 2);
    });

  it.each(['', '\n \u3000more'])("goes on with a list item's list past a hidden comment line under it (%j)", (more) => {
    assert.match(renderMarkdown(splitThread(`1. Prepare${more}\n   <!-- note -->\n2. Deploy`).body), /^<ol class="chat-ol"><li>Prepare[^<]*<\/li><li>Deploy<\/li><\/ol>$/);
  });

  it('shows nothing of a post that is only comment lines', () => {
    assert.deepEqual(conversationItems([said('<!-- threads w-a -->\n\n---\n\nhi\n<!-- thread w-a -->')]).map((i) => splitThread((i as { text: string }).text).body.trim()), ['hi']);
  });

  it("keeps a comment line in a code block as the code's", () => {
    assert.equal(splitThread(`Write it so:\n\n\`\`\`\n${tag}\n\`\`\`\n<!-- after -->`).body, `Write it so:\n\n\`\`\`\n${tag}\n\`\`\`\n`);
  });
});

describe("topicItems (a Desk's chat by topic)", () => {
  it.each([
    ['<!-- topic img (api, ui): PR #1: CI green -->\nx', { names: ['api', 'ui'], summary: 'PR #1: CI green', body: 'x', topic: 'img' }],
    ['<!-- topic img: plan -->', { names: [], summary: 'plan', body: '', topic: 'img' }],
    ['<!--topic img (api)-->\nx', { names: ['api'], summary: '', body: 'x', topic: 'img' }],
  ])('reads the topic tag %j', (text, want) => {
    assert.deepEqual(splitThread(text), want);
  });

  it.each(['<!-- topic Bad Slug: x -->', '<!-- topic img (Api): x -->', '<!-- topic img (api,, ui) -->', '<!-- topic -->'])(
    'reads %j as no topic, naming nobody', (bad) => {
      assert.equal(splitThread(`${bad}\nbody`).topic, undefined);
      assert.deepEqual(splitThread(`${bad}\nbody`).names, []);
    });

  it("reads no topic tag in a code block", () => {
    assert.deepEqual(splitThread('```\n<!-- topic img: x -->\n```').names, []);
  });

  describe('puts each item in the topics its tags, notices, quotes and answers give it', () => {
    const ask = user('add image paste'), plan = said('<!-- topic img: plan -->\nplan'), start = user('[yoicks] started api (pane p1) in /r; delivered');
    const done = user('[yoicks] api: working → done'), pr = said('<!-- topic img (api): PR #1 -->\nPR #1 is open');
    const flaky = user('fix the flaky test'), fstart = user('[yoicks] started flaky (pane p2) in /r; delivered'), fpost = said('<!-- thread flaky: PR #2 -->\nPR');
    const status = user('how is it going?'), s1 = said('<!-- topic img (api): ok -->\nok'), s2 = said('<!-- thread flaky: ci -->\nci'), s3 = said('nothing else');
    const askApi = user('> Agent: api — the API (pane p1, idle)\n\nuse 1600px'), okApi = said('Told api.');
    const dismissed = user('[yoicks] to-do dismissed by the user: Look at the cache'), okCache = said("I'll leave it.");
    const reply = user(`${quoteLine('you', 'PR #1 is open')}\n\nmerge it`), merged = said('Merged.');
    const other = user('[yoicks] direnv: not found'), pending = user('one more thing');
    const all = [ask, plan, start, done, pr, flaky, fstart, fpost, status, s1, s2, s3, askApi, okApi, other, dismissed, okCache, reply, merged, pending];
    const of = (...items: TimelineItem[]): Array<string[] | undefined> => { const t = topicItems(all); return items.map((it) => t.of.get(it)); };

    it.each([
      ["a message under its answer's", [ask], [['img']]],
      ["a worker's notices under the topic it is named in later", [start, done], [['img'], ['img']]],
      ["a thread tag's worker under a topic of its own name", [flaky, fpost], [['flaky'], ['flaky']]],
      ['a message answered on two topics under both', [status], [['img', 'flaky']]],
      ['an untagged post of a two-topic turn under none', [s3], [[]]],
      ["a quote of an agent under its topic, its untagged answer too", [askApi, okApi], [['img'], ['img']]],
      ['a notice naming no worker, and its untagged answer, under none', [dismissed, okCache], [[], []]],
      ['a reply under the post it quotes, the latest alike', [reply, merged], [['img'], ['img']]],
      ["a notice of that shape naming no worker's change under none", [other], [[]]],
      ['a message no answer came to yet under none', [pending], [[]]],
    ] as Array<[string, TimelineItem[], string[][]]>)('files %s', (_, items, want) => {
      assert.deepEqual(of(...items), want);
    });

    it('lists a message no answer came to yet as pending', () => {
      assert.deepEqual(topicItems(all).pending, [pending]);
    });

    it('lists no message answered as pending', () => {
      assert.deepEqual(topicItems([ask, plan]).pending, []);
    });

    it("lists each topic's workers", () => {
      assert.deepEqual(Object.fromEntries(topicItems(all).workers), { img: ['api'], flaky: ['flaky'] });
    });

    it("files a worker's new task, and its turn, under the topic the post after it names", () => {
      const docs = user('now the docs'), sent = user('[yoicks] sent to api: write the docs'), dpost = said('<!-- topic docs (api): on it -->\nOn it.');
      const t = topicItems([ask, plan, start, pr, docs, sent, dpost, done]);
      assert.deepEqual([start, docs, sent, done].map((it) => t.of.get(it)), [['img'], ['docs'], ['docs'], ['docs']]);
    });
  });

  describe('a message sent under a topic', () => {
    const plan = said('<!-- topic img: plan -->\nplan'), fpost = said('<!-- thread flaky: PR #2 -->\nPR');
    const sent = user(`${quoteLine('you', 'PR')}\n\n> Topic: img — plan\n\nand the docs?`), ok = said('Yes.');

    it("is filed there at once, not under the post it quotes, and isn't pending", () => {
      const t = topicItems([plan, fpost, sent]);
      assert.deepEqual([t.of.get(sent), t.pending], [['img'], []]);
    });

    it("is not filed under its answers' topics", () => {
      assert.deepEqual(topicItems([plan, fpost, sent, ok, fpost]).of.get(sent), ['img']);
    });

    it('has its untagged answer filed there too', () => {
      assert.deepEqual(topicItems([plan, sent, ok]).of.get(ok), ['img']);
    });
  });
});

describe("awaitingReply (a Desk's posts waiting on the user's reply)", () => {
  const post = (text: string, ...suggestions: string[]): TimelineItem =>
    said(suggestions.length ? `${text}\n\n<!-- suggest\n${suggestions.join('\n')}\n-->` : text);
  const tagged = (slug: string, words: string, ...s: string[]): TimelineItem => post(`<!-- topic ${slug} -->\n${words}`, ...s);
  const todo = (summary: string): TimelineItem => call('mcp__yoicks__todo', summary, 't1');
  const wake = user('[yoicks] the bridge restarted'); // a turn that isn't the user's words
  // what Needs you lists for a transcript: its chat's items (conversationItems'), by their topics
  const waiting = (raw: TimelineItem[]): string[] => {
    const items = conversationItems(raw, new Map());
    return awaitingReply(items, topicItems(items).of).map((w) => w.text);
  };

  it.each([
    ['a post its suggestions came under, by its first line', [user('ship it?'), post('**Deploy** to staging now?\nIt takes a minute.', 'go ahead', 'not yet')], ['Deploy to staging now?']],
    ['a post by its summary', [user('x'), post('<!-- topic deploy: staging waits on your go-ahead -->\nDeploy now?', 'go ahead')], ['staging waits on your go-ahead']],
    ["the last post of a reply of several, the block's", [user('x'), post('One.\n\n---\n\nTwo?', 'yes')], ['Two?']],
    ['no post without suggestions', [user('x'), post('Deploy now?')], []],
    ['no post of a turn that added a to-do', [user('x'), todo('add'), post('Added it. Deploy now?', 'yes')], []],
    ['no post of a turn that added a to-do among others', [user('x'), todo('add, done'), post('Deploy now?', 'yes')], []],
    ['no post of a turn that asked a question', [user('x'), asking('A or B?'), post('Deploy now?', 'yes')], []],
    ['a post of a turn that only ticked a to-do off', [user('x'), todo('done'), post('Done. Deploy now?', 'yes')], ['Done. Deploy now?']],
    ["a post past earlier turns' to-do and question", [user('x'), todo('add'), post('Added.'), user('y'), asking('A or B?'), post('ok'), wake, post('Deploy now?', 'yes')], ['Deploy now?']],
    ['one per topic, newest first', [wake, tagged('t-a', 'A ready?', 'yes'), wake, tagged('t-b', 'B ready?', 'yes')], ['B ready?', 'A ready?']],
    ['none where a later post on its topic has no suggestions', [wake, tagged('t-a', 'A ready?', 'yes'), wake, tagged('t-a', 'Merged.')], []],
    ['the later post on its topic', [wake, tagged('t-a', 'A ready?', 'yes'), wake, tagged('t-a', 'Deploy A too?', 'yes')], ['Deploy A too?']],
    ['the latest untagged post with suggestions', [wake, post('Clean up?', 'yes'), wake, post('Noted.'), wake, tagged('t-b', 'B?', 'yes')], ['B?', 'Clean up?']],
    ['the later of two untagged posts with suggestions', [wake, post('Clean up?', 'yes'), wake, post('Clean up the logs too?', 'yes')], ['Clean up the logs too?']],
  ] as Array<[string, TimelineItem[], string[]]>)('lists %s', (_, raw, want) => {
    assert.deepEqual(waiting(raw), want);
  });

  it('gives a post its quote line, where the chat shows it', () => {
    const items = conversationItems([user('x'), post('<!-- topic deploy -->\nDeploy now?', 'yes')], new Map());
    assert.equal(awaitingReply(items, topicItems(items).of)[0].line, quoteLine('you', 'Deploy now?'));
  });

  describe("the user's message", () => {
    const tp = tagged('t-a', 'Deploy A?', 'go ahead');
    const plain = post('Clean up?', 'yes');

    it.each([
      ['its suggestion tapped', [wake, tp, user('go ahead')], []],
      ['its suggestion under the lines a message carries before it', [wake, tp, user(`${repoLine('/src/r')}\n\ngo ahead`)], []],
      ['a message in no topic yet', [wake, tp, user('something else')], ['Deploy A?']],
      ["a later post's suggestion tapped", [wake, tp, wake, tagged('t-b', 'Deploy B?', 'go ahead'), user('go ahead')], ['Deploy A?']],
      ['a message sent under its topic', [wake, tp, user(`${topicLine('t-a', '')}\n\nlater`)], []],
      ['a message sent under another topic', [wake, tp, user(`${topicLine('t-b', '')}\n\nlater`)], ['Deploy A?']],
      ['a message answered in its topic', [wake, tp, user('which build?'), tagged('t-a', 'The latest.')], []],
      ['a reply to an untagged post', [wake, plain, user(`${quoteLine('you', 'Clean up?')}\n\nwhich ones?`)], []],
      ["an untagged post's Add to to-do", [wake, plain, user(quoteLine('add', 'Clean up?'))], []],
      ['any message naming no topic and quoting nothing', [wake, plain, user('later')], []],
      ['a reply to another post', [wake, plain, user(`${quoteLine('you', 'Other.')}\n\nok`)], ['Clean up?']],
      ['a message under a topic, for an untagged post', [wake, plain, user(`${topicLine('t-b', '')}\n\nok`)], ['Clean up?']],
      ['a wake-up, which is not the user', [wake, plain, wake], ['Clean up?']],
    ] as Array<[string, TimelineItem[], string[]]>)('answers it or not (%s)', (_, raw, want) => {
      assert.deepEqual(waiting(raw), want);
    });
  });

  describe("is the transcript's alone", () => {
    const raw = [user('x'), tagged('t-a', 'A?', 'yes'), wake, todo('add'), tagged('t-b', 'Added. B?', 'yes'), wake, post('C?', 'ok')];
    const listed = (items: TimelineItem[]): string[] => awaitingReply(items, topicItems(items).of).map((w) => w.text);
    const live = (): TimelineItem[] => {
      const calls = new Map();
      return [2, 4, 7].reduce<TimelineItem[]>((out, end, i, ends) => [...out, ...conversationItems(raw.slice(ends[i - 1] ?? 0, end), calls)], []);
    };

    it('counts a to-do added across appends', () => {
      assert.deepEqual(listed(live()), ['C?', 'A?']);
    });

    it('reads the same afresh (a bridge restarted, its Desk resumed) as appended live', () => {
      assert.deepEqual(waiting(structuredClone(raw)), listed(live()));
    });
  });
});
