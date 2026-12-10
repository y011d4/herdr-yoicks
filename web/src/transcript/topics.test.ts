import { describe, it } from 'vitest';
import assert from 'node:assert/strict';
import { conversationItems } from './conversation.ts';
import { quoteLine, repoLine, topicLine } from './quotes.ts';
import { awaitingReply, topicItems, type Topics } from './topics.ts';
import type { TimelineItem } from '../transcript.ts';
import { asking, call, said, user } from '../../test/chat.ts';

describe("topicItems (a Desk's chat by topic)", () => {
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

    it.each<[string, TimelineItem[], string[][]]>([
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
    ])('files %s', (_, items, want) => assert.deepEqual(of(...items), want));

    it.each([
      ['lists a message no answer came to yet as pending', all, [pending]],
      ['lists no message answered as pending', [ask, plan], []],
    ])('%s', (_, items, want) => assert.deepEqual(topicItems(items).pending, want));

    it("lists each topic's workers", () => assert.deepEqual(Object.fromEntries(topicItems(all).workers), { img: ['api'], flaky: ['flaky'] }));

    it("files a worker's new task, and its turn, under the topic the post after it names", () => {
      const docs = user('now the docs'), sent = user('[yoicks] sent to api: write the docs'), dpost = said('<!-- topic docs (api): on it -->\nOn it.');
      const t = topicItems([ask, plan, start, pr, docs, sent, dpost, done]);
      assert.deepEqual([start, docs, sent, done].map((it) => t.of.get(it)), [['img'], ['docs'], ['docs'], ['docs']]);
    });
  });

  describe('a message sent reading a topic (a hint for the Desk, not its topic)', () => {
    const plan = said('<!-- topic img: plan -->\nplan'), fpost = said('<!-- thread flaky: PR #2 -->\nPR');
    const sent = user(`${topicLine('img', 'plan')}\n\nand the docs?`), older = user('> Topic: img — plan\n\nand the docs?');
    const t = (...items: TimelineItem[]): Topics => topicItems([plan, fpost, ...items]);

    it.each([['its line', sent], ["an older app's line", older]])('is in no topic, pending, until an answer comes (%s)', (_, it) =>
      assert.deepEqual([t(it).of.get(it), t(it).pending], [[], [it]]));

    it('is filed under the topic its answer gives, that one', () => assert.deepEqual(t(sent, plan).of.get(sent), ['img']));

    it('is filed under the topic its answer gives, another', () => assert.deepEqual(t(sent, fpost).of.get(sent), ['flaky']));

    it('is filed under the post it quotes', () => {
      const reply = user(`${quoteLine('you', 'PR')}\n\n${topicLine('img', 'plan')}\n\nand the docs?`);
      assert.deepEqual([t(reply).of.get(reply), t(reply).pending], [['flaky'], []]);
    });
  });
});

describe("awaitingReply (a Desk's posts waiting on the user's reply)", () => {
  const post = (text: string, ...suggestions: string[]): TimelineItem =>
    said(suggestions.length ? `${text}\n\n<!-- suggest\n${suggestions.join('\n')}\n-->` : text);
  const tagged = (slug: string, words: string, ...s: string[]): TimelineItem => post(`<!-- topic ${slug} -->\n${words}`, ...s);
  const todo = (summary: string): TimelineItem => call('mcp__yoicks__todo', summary, 't1');
  const wake = user('[yoicks] the bridge restarted'); // a turn that isn't the user's words
  const listed = (items: TimelineItem[]): string[] => awaitingReply(items, topicItems(items).of).map((w) => w.text);
  // what Needs you lists for a transcript: its chat's items (conversationItems'), by their topics
  const waiting = (raw: TimelineItem[]): string[] => listed(conversationItems(raw, new Map()));

  it.each<[string, TimelineItem[], string[]]>([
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
  ])('lists %s', (_, raw, want) => assert.deepEqual(waiting(raw), want));

  it('gives a post its quote line, where the chat shows it', () => {
    const items = conversationItems([user('x'), post('<!-- topic deploy -->\nDeploy now?', 'yes')], new Map());
    assert.equal(awaitingReply(items, topicItems(items).of)[0].line, quoteLine('you', 'Deploy now?'));
  });

  describe("the user's message", () => {
    const tp = tagged('t-a', 'Deploy A?', 'go ahead');
    const plain = post('Clean up?', 'yes');

    it.each<[string, TimelineItem[], string[]]>([
      ['its suggestion tapped', [wake, tp, user('go ahead')], []],
      ['its suggestion under the lines a message carries before it', [wake, tp, user(`${repoLine('/src/r')}\n\ngo ahead`)], []],
      ['a message in no topic yet', [wake, tp, user('something else')], ['Deploy A?']],
      ["a later post's suggestion tapped", [wake, tp, wake, tagged('t-b', 'Deploy B?', 'go ahead'), user('go ahead')], ['Deploy A?']],
      ['a message sent reading its topic, no answer yet', [wake, tp, user(`${topicLine('t-a', '')}\n\nlater`)], ['Deploy A?']],
      ['a message sent reading its topic, answered in it', [wake, tp, user(`${topicLine('t-a', '')}\n\nlater`), tagged('t-a', 'Later.')], []],
      ['a message sent reading its topic, answered in another', [wake, tp, user(`${topicLine('t-a', '')}\n\nlater`), tagged('t-b', 'B.')], ['Deploy A?']],
      ['a message answered in its topic', [wake, tp, user('which build?'), tagged('t-a', 'The latest.')], []],
      ['a reply to an untagged post', [wake, plain, user(`${quoteLine('you', 'Clean up?')}\n\nwhich ones?`)], []],
      ["an untagged post's Add to to-do", [wake, plain, user(quoteLine('add', 'Clean up?'))], []],
      ['any message sent reading no topic and quoting nothing', [wake, plain, user('later')], []],
      ['a reply to another post', [wake, plain, user(`${quoteLine('you', 'Other.')}\n\nok`)], ['Clean up?']],
      ['a message sent reading a topic, for an untagged post', [wake, plain, user(`${topicLine('t-b', '')}\n\nok`)], ['Clean up?']],
      ['a wake-up, which is not the user', [wake, plain, wake], ['Clean up?']],
    ])('answers it or not (%s)', (_, raw, want) => assert.deepEqual(waiting(raw), want));
  });

  describe("is the transcript's alone", () => {
    const raw = [user('x'), tagged('t-a', 'A?', 'yes'), wake, todo('add'), tagged('t-b', 'Added. B?', 'yes'), wake, post('C?', 'ok')];
    const live = (): TimelineItem[] => {
      const calls = new Map();
      return [2, 4, 7].reduce<TimelineItem[]>((out, end, i, ends) => [...out, ...conversationItems(raw.slice(ends[i - 1] ?? 0, end), calls)], []);
    };

    it('counts a to-do added across appends', () => assert.deepEqual(listed(live()), ['C?', 'A?']));

    it('reads the same afresh (a bridge restarted, its Desk resumed) as appended live', () => assert.deepEqual(waiting(structuredClone(raw)), listed(live())));
  });
});
