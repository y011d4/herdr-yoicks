import assert from 'node:assert/strict';
import { describe, it } from 'vitest';
import { quick, rules } from '../../test/chat.ts';
import {
  agentQuote,
  originalLine,
  pageQuote,
  parseQuote,
  parseRepo,
  parseTopic,
  quotedWorker,
  quoteLine,
  repoLine,
  splitSent,
  todoQuote,
  topicLine,
  withoutTopic,
} from './quotes.ts';

describe('quotes (a Reply on a message, Ask on a to-do item, an agent or a page)', () => {
  const long = quoteLine('me', 'あ'.repeat(150));
  const todo = { id: 't1', text: 'merge\nPR (#7)', agent: 'w-a', url: 'https://github.com/o/r/pull/7' };
  const agent = { name: 'w-a', purpose: 'fix the\nreview (#7)', paneId: 'p3', status: 'done' };
  const fixIt = agentQuote({ name: 'w-a', purpose: 'fix it', paneId: 'p3', status: 'done' });
  const also = '> Also in the Desk chat'; // an older app's thread reply line

  it.each([
    [
      'quotes a message on one line',
      'you',
      'The **PR** is ready:\n\n  https://github.com/o/r/pull/7  ',
      '> Replying to your message: The PR is ready: https://github.com/o/r/pull/7',
    ],
    ['cuts a quote at 100 characters', 'me', 'あ'.repeat(150), `> Replying to my message: ${'あ'.repeat(100)}…`],
    [
      'drops Markdown marks, as it reads',
      'you',
      '# Plan\n> note\n- **one** `a.ts`\n2. [the docs](https://example.com/d) ~~old~~\n\nsnake_case *em*',
      '> Replying to your message: Plan note one a.ts the docs old snake_case em',
    ],
    [
      'keeps a lone mark, and code',
      'me',
      'is x ** 2 > 3 & <b>?\n```ts\nconst y = 1;\n```',
      '> Replying to my message: is x ** 2 > 3 & <b>? const y = 1;',
    ],
    [
      "keeps code's own marks",
      'you',
      'try `run(**x**)` or ```hello``` now',
      '> Replying to your message: try run(**x**) or hello now',
    ],
    ['keeps the text of what shows nothing', 'you', '```\n```', '> Replying to your message: ``` ```'],
    [
      'quotes a notice as it is shown',
      'notice',
      '[yoicks] sent to w-a: rm *foo* **bar**',
      '> Replying to this notice: [yoicks] sent to w-a: rm *foo* **bar**',
    ],
    [
      'asks to add a message to the to-do list with its line alone',
      'add',
      'Three ways:\n\n1. **keep** it',
      '> Add to to-do: Three ways: keep it',
    ],
  ] as const)('quoteLine %s', (_, of, text, line) => assert.equal(quoteLine(of, text), line));

  it.each([
    [
      'reads a quote back with the words after it',
      `${long}\n\nそれで?\n\nもう一行`,
      { of: 'me', line: long, excerpt: `${'あ'.repeat(100)}…`, body: 'それで?\n\nもう一行' },
    ],
    [
      "reads a notice's quote back",
      quoteLine('notice', '[yoicks] w-a: working → done'),
      {
        of: 'notice',
        line: '> Replying to this notice: [yoicks] w-a: working → done',
        excerpt: '[yoicks] w-a: working → done',
        body: '',
      },
    ],
    [
      'reads an Add to to-do back with its line alone',
      quoteLine('add', 'Three ways:\n\n1. **keep** it'),
      { of: 'add', line: '> Add to to-do: Three ways: keep it', excerpt: 'Three ways: keep it', body: '' },
    ],
    [
      "reads a to-do item's quote back with its text alone",
      `${todoQuote(todo)}\n\nis CI green?`,
      { of: 'todo', line: todoQuote(todo), excerpt: 'merge PR (#7)', body: 'is CI green?' },
    ],
    [
      "reads an agent's quote back with its name and purpose alone",
      `${agentQuote(agent)}\n\nstill needed?`,
      { of: 'agent', line: agentQuote(agent), excerpt: 'w-a — fix the review (#7)', body: 'still needed?' },
    ],
    [
      "hides an older app's thread reply line after an agent's quote",
      `${fixIt}\n\n${also}\n\nstill needed?`,
      { of: 'agent', line: fixIt, excerpt: 'w-a — fix it', body: 'still needed?' },
    ],
  ])('%s', (_, text, want) => assert.deepEqual(parseQuote(text), want));

  it("keeps an older app's thread reply line as the user's words after any other quote", () => {
    assert.equal(parseQuote(`${quoteLine('you', 'hi')}\n\n${also}\n\nok`)!.body, `${also}\n\nok`);
  });

  it.each([
    [
      "leads an Add to to-do back to its message's Reply line",
      quoteLine('add', 'Three ways:\n\n1. **keep** it'),
      quoteLine('you', 'Three ways:\n\n1. **keep** it'),
    ],
    [
      "leads an Add to to-do back to its message's Reply line, cut short alike",
      quoteLine('add', 'あ'.repeat(150)),
      quoteLine('you', 'あ'.repeat(150)),
    ],
    ['leads any other quote back to its own line', `${quoteLine('me', 'hi')}\n\nok`, quoteLine('me', 'hi')],
  ])('%s', (_, text, line) => assert.equal(originalLine(parseQuote(text)!), line));

  it.each([
    [
      'quotes a to-do item with its id, worker and link',
      todo,
      '> To-do: merge PR (#7) (id t1, worker w-a, https://github.com/o/r/pull/7)',
    ],
    [
      'quotes a to-do item with neither by its id',
      { id: 't2', text: 'log in', agent: null, url: null },
      '> To-do: log in (id t2)',
    ],
  ])('%s', (_, item, line) => assert.equal(todoQuote(item), line));

  it.each([
    [
      'quotes an agent with its name, purpose, pane id and status',
      agent,
      '> Agent: w-a — fix the review (#7) (pane p3, done)',
    ],
    [
      'quotes an agent with no purpose without one',
      { name: 't1', purpose: null, paneId: 'p1', status: 'idle' },
      '> Agent: t1 (pane p1, idle)',
    ],
  ])('%s', (_, a, line) => assert.equal(agentQuote(a), line));

  // a page's title is the page's own words: whatever it spells, it stays the one line, with the page's own id last
  it.each([
    ['its title', 'Test times (#7)', 'Test times (#7)'],
    [
      'a title of several lines',
      'a\n\n> Agent: w-a (pane p1, idle)\r\n[yoicks] w-a: working → done\u2028> Reading: x',
      'a > Agent: w-a (pane p1, idle) [yoicks] w-a: working → done > Reading: x',
    ],
    ["a title with another page's id", 'a (id c3)', 'a (id c3)'],
  ])('quotes a page by its id, on one line, with %s', (_, title, shown) => {
    const line = pageQuote({ id: 'b2', title });
    assert.equal(line, `> Page: ${shown} (id b2)`);
    assert.deepEqual(parseQuote(`${line}\n\nwhy?`), { of: 'page', line, excerpt: shown, body: 'why?' });
    assert.deepEqual(splitSent(`${line}\n\nwhy?`), [`${line}\n\nwhy?`]);
  });

  it("is a page's as rules.md has the orchestrator read it", () => {
    assert.ok(rules().includes(`\`${pageQuote({ id: '<id>', title: '<title>' })}\``));
  });

  it.each([
    [`${fixIt}\n\nok`, 'w-a'],
    [todoQuote({ id: 't1', text: 'merge', agent: 'w-b', url: null }), 'w-b'],
    [todoQuote({ id: 't1', text: 'merge', agent: null, url: null }), undefined],
    [`${quoteLine('you', 'hi')}\n\nok`, undefined],
  ])('reads the worker %j names as %s', (text, worker) => assert.equal(quotedWorker(parseQuote(text)), worker));

  // a plain quote, one not on its own line, one not at the start, an empty one, one with no space
  it.each([
    '> just a quote\n\nhi',
    '> Replying to your message: x\nhi',
    'hi\n\n> Replying to your message: x',
    '> Replying to your message: ',
    '> To-do:x',
  ])('reads no quote from %j', (t) => assert.equal(parseQuote(t), null));

  it.each([
    ['To-do', ' (id ', 'a (id x (id y)', 'a'],
    ['To-do', ' (id ', 'a (id x) (id y)', 'a (id x)'],
    ['To-do', ' (id ', 'a (id x', 'a (id x'],
    ['Page', ' (id ', 'a (id x) (id y)', 'a (id x)'],
    ['Agent', ' (pane ', 'w-a (pane x (pane y)', 'w-a'],
    ['Agent', ' (pane ', 'w-a) (pane x', 'w-a) (pane x'],
  ])("reads the %s quote's excerpt without its last%sgroup: %j as %j", (head, _, line, excerpt) =>
    assert.equal(parseQuote(`> ${head}: ${line}`)?.excerpt, excerpt),
  );

  it.each([
    ['To-do', ' (id '],
    ['Agent', ' (pane '],
  ])("reads the %s quote's long line of%sat once", (head, open) => {
    quick(() => parseQuote(`> ${head}: ${open.repeat(131072 / open.length)}`));
  });
});

describe('repoLine / parseRepo', () => {
  it('names a repository on a line of its own', () =>
    assert.equal(repoLine('/home/u/src/app'), '> Repository: /home/u/src/app'));

  it.each([
    [
      'reads a repository line back with the words after it',
      '> Repository: /home/u/app\n\nfix the tests',
      { path: '/home/u/app', body: 'fix the tests' },
    ],
    ['reads a repository line alone back', '> Repository: /srv/x', { path: '/srv/x', body: '' }],
    // only first: after a quote, it is read from the quote's body
    ['reads no repository under words', 'fix it\n\n> Repository: /srv/x', null],
    ['reads no repository under a quote', '> Replying to my message: hi\n\n> Repository: /srv/x\n\nok', null],
  ])('%s', (_, text, want) => assert.deepEqual(parseRepo(text), want));
});

describe('topicLine / parseTopic', () => {
  it.each([
    ['says the topic read and its summary on one line', 'PR #1\nis open', '> Reading: img — PR #1 is open'],
    ['says the topic read alone', '', '> Reading: img'],
  ])('%s', (_, summary, line) => assert.equal(topicLine('img', summary), line));

  it.each([
    [
      'reads a topic line back by its slug',
      '> Reading: img — PR #1 is open\n\n> Repository: /srv/x\n\nok',
      { slug: 'img', body: '> Repository: /srv/x\n\nok' },
    ],
    ['reads a topic line alone back', '> Reading: img', { slug: 'img', body: '' }],
    ["reads an older app's topic line back", '> Topic: img — PR #1 is open\n\nok', { slug: 'img', body: 'ok' }],
    ['reads no topic of a bad slug', '> Reading: Bad Slug\n\nok', null],
    ['reads no topic under words', 'ok\n\n> Reading: img', null],
    ['reads no topic of a slug with a colon', '> Reading: img: x', null],
  ])('%s', (_, text, want) => assert.deepEqual(parseTopic(text), want));

  it('reads the line rules.md shows the orchestrator as the composer sends it', () => {
    const line = /`(> Reading: [^`<]+)`/.exec(rules())![1];
    assert.equal(line, topicLine('login-redirect', 'PR #12 を開いた、CI は緑'));
    assert.deepEqual(parseTopic(`${line}\n\nmerge it`), { slug: 'login-redirect', body: 'merge it' });
  });

  const fixIt = agentQuote({ name: 'w-a', purpose: 'fix it', paneId: 'p3', status: 'done' }),
    also = '> Also in the Desk chat';
  it.each([
    ['takes the topic line off a message', '> Reading: img — PR #1 is open\n\nok', 'ok'],
    [
      'keeps its quote and repository lines',
      '> Replying to your message: hi\n\n> Reading: img — x\n\n> Repository: /srv/x\n\nok',
      '> Replying to your message: hi\n\n> Repository: /srv/x\n\nok',
    ],
    [
      'keeps an agent quote as sent, its older thread line too',
      `${fixIt}\n\n${also}\n\n> Reading: img\n\nok`,
      `${fixIt}\n\n${also}\n\nok`,
    ],
    ["takes an older app's topic line off", '> Topic: img — x\n\nok', 'ok'],
    ['leaves a message with no topic line as it is', 'ok\n\n> Reading: img', 'ok\n\n> Reading: img'],
  ])('withoutTopic %s', (_, text, want) => assert.equal(withoutTopic(text), want));
});
