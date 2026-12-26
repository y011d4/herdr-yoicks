import assert from 'node:assert/strict';
import { describe, it } from 'vitest';
import { quick, said, user } from '../../test/chat.ts';
import type { TimelineItem } from '../transcript.ts';
import { conversationItems } from './conversation.ts';
import { agentQuote, quoteLine, todoQuote, topicLine } from './quotes.ts';
import { openReplies, type Topics, topicItems, underParents } from './topics.ts';

describe('underParents (the topic each shows under)', () => {
  it.each([
    ['its parent', { a: 'b', b: '' }, { a: 'b' }],
    ["its parent's own, one level", { a: 'b', b: 'c', c: 'd', d: undefined }, { a: 'd', b: 'd', c: 'd' }],
    ['none for one not there', { a: 'gone', b: 'a' }, { b: 'a' }],
    ['none for its own slug', { a: 'a', b: 'a' }, { b: 'a' }],
    ['none for two that name each other', { a: 'b', b: 'a' }, {}],
    ['none for a loop, but for one that names a topic of it', { x: 'a', c: 'a', a: 'b', b: 'c' }, { x: 'a' }],
    ['the same, those of the loop listed first', { b: 'c', c: 'a', a: 'b', x: 'a', y: 'x' }, { x: 'a', y: 'a' }],
  ] as [string, Record<string, string | undefined>, Record<string, string>][])('is %s', (_, named, want) => {
    const list = Object.entries(named).map(([slug, parent]) => ({ slug, parent, n: 1 }));
    const under = underParents(list);
    assert.deepEqual(
      under.map((x) => x.slug),
      Object.keys(named),
      'in its order',
    );
    assert.deepEqual(Object.fromEntries(under.flatMap((x) => (x.parent ? [[x.slug, x.parent]] : []))), want);
  });
});

it('finds the tops of a long chain at once', () => {
  const chain = Array.from({ length: 5_000 }, (_, i) => ({ slug: `t${i}`, parent: i ? `t${i - 1}` : '' }));
  quick(() =>
    assert.ok(
      [chain, [...chain].reverse()].every((l) => underParents(l).every((x) => x.parent === 't0' || x.slug === 't0')),
    ),
  );
});

describe("topicItems (a Desk's chat by topic)", () => {
  describe('puts each item in the topics its tags, notices, quotes and answers give it', () => {
    const ask = user('add image paste'),
      plan = said('<!-- topic img: plan -->\nplan'),
      start = user('[yoicks] started api (pane p1) in /r; delivered');
    const done = user('[yoicks] api: working → done'),
      pr = said('<!-- topic img (api): PR #1 -->\nPR #1 is open');
    const flaky = user('fix the flaky test'),
      fstart = user('[yoicks] started flaky (pane p2) in /r; delivered'),
      fpost = said('<!-- thread flaky: PR #2 -->\nPR');
    const status = user('how is it going?'),
      s1 = said('<!-- topic img (api): ok -->\nok'),
      s2 = said('<!-- thread flaky: ci -->\nci'),
      s3 = said('nothing else');
    const askApi = user('> Agent: api — the API (pane p1, idle)\n\nuse 1600px'),
      okApi = said('Told api.');
    const dismissed = user('[yoicks] to-do dismissed by the user: Look at the cache'),
      okCache = said("I'll leave it.");
    const reply = user(`${quoteLine('you', 'PR #1 is open')}\n\nmerge it`),
      merged = said('Merged.');
    const other = user('[yoicks] direnv: not found'),
      pending = user('one more thing');
    const all = [
      ask,
      plan,
      start,
      done,
      pr,
      flaky,
      fstart,
      fpost,
      status,
      s1,
      s2,
      s3,
      askApi,
      okApi,
      other,
      dismissed,
      okCache,
      reply,
      merged,
      pending,
    ];
    const of = (...items: TimelineItem[]): Array<string[] | undefined> => {
      const t = topicItems(all);
      return items.map((it) => t.of.get(it));
    };

    it.each<[string, TimelineItem[], string[][]]>([
      ["a message under its answer's", [ask], [['img']]],
      ["a worker's notices under the topic it is named in later", [start, done], [['img'], ['img']]],
      ["a thread tag's worker under a topic of its own name", [flaky, fpost], [['flaky'], ['flaky']]],
      ['a message answered on two topics under both', [status], [['img', 'flaky']]],
      ['an untagged post of a two-topic turn under none', [s3], [[]]],
      ['a quote of an agent under its topic, its untagged answer too', [askApi, okApi], [['img'], ['img']]],
      ['a notice naming no worker, and its untagged answer, under none', [dismissed, okCache], [[], []]],
      ['a reply under the post it quotes, the latest alike', [reply, merged], [['img'], ['img']]],
      ["a notice of that shape naming no worker's change under none", [other], [[]]],
      ['a message no answer came to yet under none', [pending], [[]]],
    ])('files %s', (_, items, want) => assert.deepEqual(of(...items), want));

    it.each([
      ['lists a message no answer came to yet as pending', all, [pending]],
      ['lists no message answered as pending', [ask, plan], []],
    ])('%s', (_, items, want) => assert.deepEqual(topicItems(items).pending, want));

    it("lists each topic's workers", () =>
      assert.deepEqual(Object.fromEntries(topicItems(all).workers), { img: ['api'], flaky: ['flaky'] }));

    it("files a worker's new task, and its turn, under the topic the post after it names", () => {
      const docs = user('now the docs'),
        sent = user('[yoicks] sent to api: write the docs'),
        dpost = said('<!-- topic docs (api): on it -->\nOn it.');
      const t = topicItems([ask, plan, start, pr, docs, sent, dpost, done]);
      assert.deepEqual(
        [start, docs, sent, done].map((it) => t.of.get(it)),
        [['img'], ['docs'], ['docs'], ['docs']],
      );
    });
  });

  describe('a message quoting a worker (an agent, a to-do item of one)', () => {
    const plan = said('<!-- topic img (api): plan -->\nplan'),
      docs = said('<!-- topic docs: on it -->\nOn it.'),
      img = said('<!-- topic img (api): ok -->\nok');
    const quotes = [
      agentQuote({ name: 'api', purpose: 'the API', paneId: 'p1', status: 'idle' }),
      todoQuote({ id: 't1', text: 'Look at the cache', agent: 'api', url: null }),
    ];
    const of = (quote: string, ...answer: TimelineItem[]): [string[] | undefined, TimelineItem[]] => {
      const msg = user(`${quote}\n\nand the docs?`),
        t = topicItems([plan, msg, ...answer]);
      return [t.of.get(msg), t.pending];
    };

    it.each(quotes)("is filed under the topic its answer gives, not the worker's (%s)", (q) =>
      assert.deepEqual(of(q, docs), [['docs'], []]),
    );

    it.each(quotes)("is filed under the worker's topic when its answer gives that (%s)", (q) =>
      assert.deepEqual(of(q, img), [['img'], []]),
    );

    it.each(quotes)("is filed under the worker's topic, not pending, until an answer comes (%s)", (q) =>
      assert.deepEqual(of(q), [['img'], []]),
    );
  });

  describe('a message sent reading a topic (a hint for the Desk, not its topic)', () => {
    const plan = said('<!-- topic img: plan -->\nplan'),
      fpost = said('<!-- thread flaky: PR #2 -->\nPR');
    const sent = user(`${topicLine('img', 'plan')}\n\nand the docs?`),
      older = user('> Topic: img — plan\n\nand the docs?');
    const t = (...items: TimelineItem[]): Topics => topicItems([plan, fpost, ...items]);

    it.each([
      ['its line', sent],
      ["an older app's line", older],
    ])('is in no topic, pending, until an answer comes (%s)', (_, it) =>
      assert.deepEqual([t(it).of.get(it), t(it).pending], [[], [it]]),
    );

    it('is filed under the topic its answer gives, that one', () =>
      assert.deepEqual(t(sent, plan).of.get(sent), ['img']));

    it('is filed under the topic its answer gives, another', () =>
      assert.deepEqual(t(sent, fpost).of.get(sent), ['flaky']));

    it('is filed under the post it quotes', () => {
      const reply = user(`${quoteLine('you', 'PR')}\n\n${topicLine('img', 'plan')}\n\nand the docs?`);
      assert.deepEqual([t(reply).of.get(reply), t(reply).pending], [['flaky'], []]);
    });
  });
});

describe('openReplies (the posts that show their suggestions)', () => {
  // a chat in short: `a1` a post of topic a (`_1`: of none) in the words "1?", suggesting ok and no (`a1.`: nothing);
  // `a1=ok` the user's reply to it (`x+y`: two in one turn); else the user's words
  const read = (s: string): TimelineItem => {
    const [, topic, n, bare] = /^([ab_])(\d)(\.?)$/.exec(s) ?? [];
    if (n)
      return said(
        `${topic === '_' ? '' : `<!-- topic ${topic} -->\n`}${n}?${bare ? '' : '\n\n<!-- suggest\nok\nno\n-->'}`,
      );
    const sent = (m: string) =>
      m.replace(/^(.)(\d)=/, (_, t, d) => `${quoteLine('you', `${d}?`)}\n\n${t === '_' ? '' : `> Reading: ${t}\n\n`}`);
    return user(s.split('+').map(sent).join('\n'));
  };
  it.each<[string, string, string, string]>([
    ['each topic’s newest, whatever came between', 'a1 a2 yes b3 [yoicks]_w:_working_→_done', '', 'a2? b3?'],
    ['not once its topic has a newer post', 'a1 b2 a3.', '', 'b2?'],
    ['answered with one, on its way', 'a1 b2', 'a1=no', 'a1=no b2?'],
    ['answered, two taken in as one turn', 'a1 b2 a1=no+b2=ok', '', 'a1=no b2=ok'],
    ['answered with one, then a newer post', 'a1 a1=ok a2', '', 'a1=ok a2?'],
    [
      'answered with one first, then in other words, or with more typed after it',
      'a1 b2 a1=ok a1=later b2=no+hm',
      '',
      'a1=ok b2=no',
    ],
    ['answered in other words', 'a1 b2 a1=later', '', 'b2?'],
    ['an older post of its topic answered, on its way', 'a1 a2 b3', 'a1=later', 'b3?'],
    ['answered with no quote, once the Desk answered under its topic', 'a1 b2 done a3.', '', 'b2?'],
    ['of the posts in no topic the newest alone', '_1 _2 a3', '', '_2? a3?'],
    ['none of those once a message is in no topic', '_1 a2 hm', '', 'a2?'],
    ['of two topics’ posts in the same words, the one of the topic it names', 'a1 b1 a1=ok', '', 'a1=ok b1?'],
  ])('%s', (_, chat, outbox, want) => {
    const items = conversationItems(chat.split(' ').map(read));
    const { of } = topicItems(items);
    const open = openReplies(items, of, outbox ? [(read(outbox) as { text: string }).text] : []);
    const shown = [...open]
      .reverse()
      .map(([it, o]) => `${of.get(it)![0] ?? '_'}${o.quote.at(-2)}${o.picked ? `=${o.picked}` : '?'}`);
    assert.equal(shown.join(' '), want);
  });
});
