/** transcript/topics.ts — a Desk chat's topics (topicItems), the topic each shows under (underParents), those shown with
 *  one picked (topicFamily), and the posts that still offer their suggestions (openReplies). */
import type { TimelineItem } from '../transcript.ts';
import { COMPACTION, fromTool, isInterrupt, STATUS_NOTICE, splitNotices, WORKER_NOTICE } from './notices.ts';
import { splitThread } from './posts.ts';
import { originalLine, parseQuote, parseRepo, parseTopic, quotedWorker, quoteLine, withoutTopic } from './quotes.ts';

// the bridge's line that names a worker without WORKER_NOTICE's form: a to-do item of its ticked off by the user
// (`… (<name>, <url>)`)
const TICKED_OFF = /^\[yoicks\] to-do (?:done|dismissed) by the user: .*\(([a-z][a-z0-9_-]{0,31})(?:, [^()]*)?\)$/s;

// the Desk's own calls as notices (agent_start, agent_prompt): part of its turn, never one
const CALL_NOTICE = /^\[yoicks\] (?:started |(?:not )?sent to |removed )/;
// a user item that begins a turn: the user's message, a wake-up (not a notice of the Desk's calls, a line made from a
// tool's result, an interrupt's or a compaction's line, which come within a turn)
const isTurn = (it: TimelineItem): it is Extract<TimelineItem, { kind: 'user' }> =>
  it.kind === 'user' &&
  !fromTool.has(it) &&
  !isInterrupt(it) &&
  !CALL_NOTICE.test(it.text) &&
  !COMPACTION.test(it.text);
// the quote lines an item can be replied to with, as the chat's Reply makes them (chat/Message.tsx's Repliable); each item's once
const replies = new WeakMap<TimelineItem, string[]>();
const replyLines = (it: TimelineItem): string[] => {
  if (!replies.has(it)) replies.set(it, quotesOf(it));
  return replies.get(it)!;
};
const quotesOf = (it: TimelineItem): string[] => {
  if (it.kind === 'assistant') {
    const { body, summary } = splitThread(it.text);
    return [quoteLine('you', body.trim() ? body : summary)];
  }
  if (it.kind !== 'user') return [];
  const { before, body, after } = splitNotices(it.text);
  const q = parseQuote(body),
    t = parseTopic(q ? q.body : body),
    r = parseRepo(t ? t.body : q ? q.body : body);
  const words = r ? r.body : t ? t.body : q ? q.body : body;
  return [
    ...(words.trim() ? [quoteLine('me', words)] : []),
    ...[...before, ...after].map((l) => quoteLine('notice', l)),
  ];
};

/** The item of `before` that a message of the user's quotes, if any: the last with its quote line, but one in the topic the
 *  message names first (posts of two topics may start in the same words). */
const quoted = (before: TimelineItem[], of: Topics['of'], body: string): TimelineItem | undefined => {
  const q = parseQuote(body);
  if (!q || q.of === 'todo' || q.of === 'agent') return;
  const line = originalLine(q);
  const topic = parseTopic(q.body)?.slug ?? '';
  const alike = before.filter((it) => replyLines(it).includes(line));
  return alike.filter((it) => of.get(it)!.includes(topic)).at(-1) ?? alike.at(-1);
};

/** A Desk chat's topics (topicItems): each item's ([]: none, the whole chat's only), the workers each topic has (its tags',
 *  its notices'), the one a topic tag last put each worker under (`now`), and the user's messages no answer has come to yet
 *  (`pending`: a filtered chat shows them at its end). */
export interface Topics {
  of: Map<TimelineItem, string[]>;
  workers: Map<string, string[]>;
  now: Map<string, string>;
  pending: TimelineItem[];
}

/**
 * Which topics each item of a Desk's chat (conversationItems') is in, from the transcript alone (the Desk tags its posts;
 * the user's messages name none: the topic one was sent reading, its `> Reading:` line, is the Desk's hint, and what it
 * quotes or its answer files it). A worker's topic is the one a topic tag last put it under before that item (none yet: the first one after
 * it), else its own name, so a thread tag's workers are topics as they are. In order:
 * 1. what an item says itself: a tagged post its topic (a thread tag: its workers'); a notice of a worker's its worker's;
 * 2. a turn that says nothing (the user's message, a wake-up): what it quotes (a post or message replied to, a post added
 *    to the to-do list), else what answers it, the items after it up to the next turn (posts, the Desk's call notices):
 *    several, each; none yet, none (`pending` while nothing came after it at all); the user's message quoting a worker (an
 *    agent, a to-do item's) is in that worker's topic while its answer gives none (none yet, or untagged), as the Desk may
 *    answer it under another;
 * 3. an untagged item within a turn (a post, a question): that turn's topic, when it has exactly one.
 * Wrong, it loses nothing: an item in no topic, or in an extra one, is in the whole chat as ever.
 */
export function topicItems(items: TimelineItem[]): Topics {
  const tags = items.map((it) => (it.kind === 'assistant' ? splitThread(it.text) : null));
  const first = new Map<string, string>();
  for (const t of tags) for (const w of t?.topic ? t.names : []) if (!first.has(w)) first.set(w, t!.topic!);
  const now = new Map<string, string>();
  const workers = new Map<string, Set<string>>();
  const own = (w: string, next?: string): string => {
    // worker `w`'s topic here (`next`: the one a tag later in the turn gives it), which has it
    const t = next ?? now.get(w) ?? first.get(w) ?? w;
    workers.set(t, (workers.get(t) ?? new Set()).add(w));
    return t;
  };
  const of = new Map<TimelineItem, string[]>();
  const set = (it: TimelineItem, ts: string[]): void => {
    of.set(it, [...new Set(ts)]);
  };
  const quoting = new Set<TimelineItem>(); // the user's messages in the topic of the worker they quote, until an answer gives one
  items.forEach((it, i) => {
    const t = tags[i];
    if (t?.topic) for (const w of t.names) now.set(w, t.topic);
    if (t?.topic && !workers.has(t.topic)) workers.set(t.topic, new Set());
    if (t) {
      const owned = t.names.map((n) => own(n));
      return set(it, t.topic ? [t.topic] : owned);
    }
    if (it.kind !== 'user') return set(it, []);
    const { before, body, after } = splitNotices(it.text);
    const named = [...before, ...after].flatMap((l) => {
      const m = WORKER_NOTICE.exec(l);
      return m && (m[1] !== '[yoicks] ' || STATUS_NOTICE.test(l)) ? m[2] : (TICKED_OFF.exec(l)?.[1] ?? []);
    });
    const w = quotedWorker(parseQuote(body));
    if (!named.length && w) quoting.add(it);
    // a call's notice (a start, a task sent): the topic the Desk's tag after it in the same turn puts its worker under, if
    // any (a worker given new work comes before the post that names its new topic)
    const next = (n: string): string | undefined => {
      for (let j = i + 1; !isTurn(it) && j < items.length && !isTurn(items[j]); j++)
        if (tags[j]?.topic && tags[j]!.names.includes(n)) return tags[j]!.topic;
    };
    set(it, named.length ? named.map((n) => own(n, next(n))) : w ? [own(w)] : []);
  });
  let turn: TimelineItem | null = null;
  items.forEach((it, i) => {
    if (!isTurn(it)) {
      if (turn && !of.get(it)!.length && of.get(turn)!.length === 1) set(it, of.get(turn)!);
      return;
    }
    turn = it;
    if (of.get(it)!.length && !quoting.has(it)) return;
    let ts = of.get(quoted(items.slice(0, i), of, splitNotices(it.text).body)!) ?? [];
    if (!ts.length) for (let j = i + 1; j < items.length && !isTurn(items[j]); j++) ts = [...ts, ...of.get(items[j])!];
    set(it, ts.length ? ts : of.get(it)!);
  });
  const pending: TimelineItem[] = [];
  for (let i = items.length - 1; i >= 0 && isTurn(items[i]); i--)
    if (!of.get(items[i])!.length) pending.unshift(items[i]); // unanswered, and no topic of its own
  return { of, workers: new Map([...workers].map(([t, ws]) => [t, [...ws]])), now, pending };
}

/**
 * `list`'s topics, each `parent` (the one its posts last named) made the topic it shows under: one level only, so its
 * parent's own, and so on up to one with none. One not in `list` is none, and so are its own slug and, for each topic of a
 * loop, the one it names.
 */
export function underParents<T extends { slug: string; parent?: string }>(list: T[]): T[] {
  const named = new Map(list.map((x) => [x.slug, x.parent]));
  const tops = new Map<string, string>(); // of each walked over so far, once, however long the chain
  for (const { slug } of list) {
    const path: string[] = [];
    let p: string | undefined = slug;
    for (; p && named.has(p) && !tops.has(p); p = named.get(p)) {
      path.push(p);
      tops.set(p, p); // its own top for now, and for good in a loop
    }
    const top = tops.get(p!) ?? path.at(-1)!; // that of the one it came to (a loop's, itself), or the last
    for (const s of path) {
      if (s === p) break;
      tops.set(s, top);
    }
  }
  return list.map((x) => {
    const top = tops.get(x.slug);
    return { ...x, parent: top === x.slug ? undefined : top };
  });
}

/** The topics a chat shows with `slug` of `list` (underParents') picked: it and those under it (a branch has none). */
export const topicFamily = (slug: string, list: { slug: string; parent?: string }[]): string[] => [
  slug,
  ...list.filter((x) => x.parent === slug).map((x) => x.slug),
];

/**
 * The posts of a Desk's chat (`items`, filed `of` topicItems) that show their suggestions, each with its quote line and the
 * one the user answered it with ('': none, they are offered): offered under the newest post of its topic (of those in no
 * topic, the newest of them all) until a message of the user's in that topic; one answered with a suggestion first keeps it.
 * From the transcript and the messages on their way to it (`outbox`) alone, so a reload and another device show the same.
 */
export function openReplies(
  items: TimelineItem[],
  of: Topics['of'],
  outbox: string[],
): Map<TimelineItem, { quote: string; picked: string }> {
  const mine = items.map((it) => (isTurn(it) ? splitNotices(it.text).body : ''));
  const topicsOf = (it?: TimelineItem): string[] => (it && of.get(it)!.length ? of.get(it)! : ['']);
  const answers = new Map<TimelineItem, string>(); // each post replied to: the first reply's words
  const past = new Set<string>(); // the topics of what came after
  [...mine, ...outbox].forEach((text, i) => {
    const post = quoted(items.slice(0, i), of, text);
    if (post && !answers.has(post)) answers.set(post, parseQuote(withoutTopic(text))!.body.trim());
    if (i >= items.length) for (const t of topicsOf(post)) past.add(t);
  });
  const out = new Map<TimelineItem, { quote: string; picked: string }>();
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i];
    if (it.kind !== 'assistant' && !mine[i]) continue;
    const topics = topicsOf(it);
    if (it.kind === 'assistant' && it.suggest) {
      const answer = answers.get(it);
      const picked = it.suggest.find((s) => `${answer}\n`.startsWith(`${s}\n`)) ?? ''; // (or with one typed after it, joined)
      if (picked || (answer === undefined && !topics.some((t) => past.has(t))))
        out.set(it, { quote: replyLines(it)[0], picked });
    }
    for (const t of topics) past.add(t);
  }
  return out;
}
