/** transcript/topics.ts — a Desk chat's topics (topicItems) and its posts waiting on the user's reply (awaitingReply). */
import type { TimelineItem } from '../transcript.ts';
import { suggested, todoAdded } from './conversation.ts';
import { oneLine, plain } from './markdown.ts';
import { COMPACTION, fromTool, isInterrupt, splitNotices, STATUS_NOTICE, WORKER_NOTICE } from './notices.ts';
import { splitThread } from './posts.ts';
import { originalLine, parseQuote, parseRepo, parseTopic, quotedWorker, quoteLine } from './quotes.ts';

// the bridge's line that names a worker without WORKER_NOTICE's form: a to-do item of its ticked off by the user
// (`… (<name>, <url>)`)
const TICKED_OFF = /^\[yoicks\] to-do (?:done|dismissed) by the user: .*\(([a-z][a-z0-9_-]{0,31})(?:, [^()]*)?\)$/s;

// the Desk's own calls as notices (agent_start, agent_prompt): part of its turn, never one
const CALL_NOTICE = /^\[yoicks\] (?:started |(?:not )?sent to |removed )/;
// a user item that begins a turn: the user's message, a wake-up (not a notice of the Desk's calls, a line made from a
// tool's result, an interrupt's or a compaction's line, which come within a turn)
const isTurn = (it: TimelineItem): it is Extract<TimelineItem, { kind: 'user' }> =>
  it.kind === 'user' && !fromTool.has(it) && !isInterrupt(it) && !CALL_NOTICE.test(it.text) && !COMPACTION.test(it.text);
// the quote lines an item can be replied to with, as the chat's Reply makes them (chat/Message.tsx's Repliable); each item's once
const replies = new WeakMap<TimelineItem, string[]>();
const replyLines = (it: TimelineItem): string[] => {
  if (!replies.has(it)) replies.set(it, quotesOf(it));
  return replies.get(it)!;
};
const quotesOf = (it: TimelineItem): string[] => {
  if (it.kind === 'assistant') { const { body, summary } = splitThread(it.text); return [quoteLine('you', body.trim() ? body : summary)]; }
  if (it.kind !== 'user') return [];
  const { before, body, after } = splitNotices(it.text);
  const q = parseQuote(body), t = parseTopic(q ? q.body : body), r = parseRepo(t ? t.body : q ? q.body : body);
  const words = r ? r.body : t ? t.body : q ? q.body : body;
  return [...(words.trim() ? [quoteLine('me', words)] : []), ...[...before, ...after].map((l) => quoteLine('notice', l))];
};

/** A Desk chat's topics (topicItems): each item's ([]: none, the whole chat's only), the workers each topic has (its tags',
 *  its notices'), and the user's messages no answer has come to yet (`pending`: a filtered chat shows them at its end). */
export interface Topics { of: Map<TimelineItem, string[]>; workers: Map<string, string[]>; pending: TimelineItem[] }

/**
 * Which topics each item of a Desk's chat (conversationItems') is in, from the transcript alone (the Desk tags its posts;
 * the user's messages name one only as sent under it). A worker's topic is the one a topic tag last put it under before
 * that item (none yet: the first one after it), else its own name, so a thread tag's workers are topics as they are. In
 * order:
 * 1. what an item says itself: a tagged post its topic (a thread tag: its workers'); the user's message sent under a topic
 *    (its `> Topic:` line) that one; a notice of a worker's its worker's; the user's message what its quote names (an
 *    agent, a to-do item's worker);
 * 2. a turn that says nothing (the user's message, a wake-up): what it quotes (a post or message replied to, a post added
 *    to the to-do list), else what answers it, the items after it up to the next turn (posts, the Desk's call notices):
 *    several, each; none yet, none (`pending` while nothing came after it at all);
 * 3. an untagged item within a turn (a post, a question): that turn's topic, when it has exactly one.
 * Wrong, it loses nothing: an item in no topic, or in an extra one, is in the whole chat as ever.
 */
export function topicItems(items: TimelineItem[]): Topics {
  const tags = items.map((it) => (it.kind === 'assistant' ? splitThread(it.text) : null));
  const first = new Map<string, string>();
  for (const t of tags) for (const w of t?.topic ? t.names : []) if (!first.has(w)) first.set(w, t!.topic!);
  const now = new Map<string, string>();
  const workers = new Map<string, Set<string>>();
  const own = (w: string, next?: string): string => { // worker `w`'s topic here (`next`: the one a tag later in the turn gives it), which has it
    const t = next ?? now.get(w) ?? first.get(w) ?? w;
    workers.set(t, (workers.get(t) ?? new Set()).add(w));
    return t;
  };
  const of = new Map<TimelineItem, string[]>();
  const set = (it: TimelineItem, ts: string[]): void => { of.set(it, [...new Set(ts)]); };
  items.forEach((it, i) => {
    const t = tags[i];
    if (t?.topic) for (const w of t.names) now.set(w, t.topic);
    if (t?.topic && !workers.has(t.topic)) workers.set(t.topic, new Set());
    if (t) return set(it, t.topic ? (t.names.forEach((n) => own(n)), [t.topic]) : t.names.map((n) => own(n)));
    if (it.kind !== 'user') return set(it, []);
    const { before, body, after } = splitNotices(it.text);
    const named = [...before, ...after].flatMap((l) => {
      const m = WORKER_NOTICE.exec(l);
      return m && (m[1] !== '[yoicks] ' || STATUS_NOTICE.test(l)) ? m[2] : TICKED_OFF.exec(l)?.[1] ?? [];
    });
    const q = parseQuote(body), w = quotedWorker(q), topic = parseTopic(q ? q.body : body)?.slug; // sent under a topic: that one
    if (topic) return set(it, [topic]);
    // a call's notice (a start, a task sent): the topic the Desk's tag after it in the same turn puts its worker under, if
    // any (a worker given new work comes before the post that names its new topic)
    const next = (n: string): string | undefined => {
      for (let j = i + 1; !isTurn(it) && j < items.length && !isTurn(items[j]); j++) if (tags[j]?.topic && tags[j]!.names.includes(n)) return tags[j]!.topic;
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
    if (of.get(it)!.length) return;
    const q = parseQuote(splitNotices(it.text).body);
    const line = q && q.of !== 'todo' && q.of !== 'agent' ? originalLine(q) : null;
    let ts: string[] = [];
    for (let j = i - 1; line && j >= 0; j--) if (replyLines(items[j]).includes(line)) { ts = of.get(items[j])!; break; }
    if (!ts.length) for (let j = i + 1; j < items.length && !isTurn(items[j]); j++) ts = [...ts, ...of.get(items[j])!];
    set(it, ts);
  });
  const pending: TimelineItem[] = [];
  for (let i = items.length - 1; i >= 0 && isTurn(items[i]); i--) if (!of.get(items[i])!.length) pending.unshift(items[i]); // unanswered, and no topic of its own
  return { of, workers: new Map([...workers].map(([t, ws]) => [t, [...ws]])), pending };
}

/** A post of the Desk's that waits on the user's reply (awaitingReply). */
export interface Awaiting {
  post: TimelineItem;
  /** its quote line (chat/Message.tsx's data-quote): where the chat shows it */
  line: string;
  /** what it is about: its tag's summary, else its first line */
  text: string;
}

/**
 * The Desk's posts (`items`, a Desk chat's, conversationItems'; `of`: their topics, topicItems') that wait on the user's
 * reply, newest first: a post its message's suggestions came under, in a turn where the Desk neither added a to-do nor
 * asked a question (those the Desk shows already). One per topic, its latest post's (the untagged ones: their latest with
 * suggestions), so a later post on its topic replaces it, without suggestions clearing it. The user's message after it
 * answers it: one of its suggestions as sent, a reply to it (or its Add to to-do), one in its topic (sent under it, or
 * answered in it); an untagged post's, any naming no topic and quoting nothing.
 * ponytail: a turn that adds its to-do after its last post marks the next turn's post (afterTodo)
 */
export function awaitingReply(items: TimelineItem[], of: Map<TimelineItem, string[]>): Awaiting[] {
  const turns: number[] = []; // each item's turn
  const handled = new Set<number>(); // the turns with a to-do added or a question asked
  const latest = new Map<string, number>(); // each topic's latest post
  items.forEach((it, i) => {
    turns.push((turns.at(-1) ?? 0) + (isTurn(it) ? 1 : 0));
    if (todoAdded.has(it) || (it.kind === 'tool_use' && it.name === 'AskUserQuestion')) handled.add(turns[i]);
    if (it.kind !== 'assistant') return;
    const ts = of.get(it) ?? [];
    for (const t of ts.length ? ts : suggested.has(it) ? [''] : []) latest.set(t, i);
  });
  const out: Awaiting[] = [];
  for (const i of [...new Set(latest.values())].sort((a, b) => b - a)) {
    const post = items[i], offered = suggested.get(post), ts = of.get(post) ?? [];
    if (!offered || handled.has(turns[i]) || post.kind !== 'assistant') continue;
    const line = replyLines(post)[0];
    let onShow = true; // its suggestions the latest offered: an older post's alike aren't the ones tapped
    const answered = items.slice(i + 1).some((it) => {
      onShow &&= !suggested.has(it);
      const body = isTurn(it) ? splitNotices(it.text).body : '';
      if (!body.trim()) return false; // not the user's words: a wake-up, the Desk's own
      const q = parseQuote(body), tp = parseTopic(q ? q.body : body), r = parseRepo(tp ? tp.body : q ? q.body : body);
      if (onShow && offered.includes((r ? r.body : tp ? tp.body : q ? q.body : body).trim())) return true;
      if (q && (q.of === 'you' || q.of === 'add') && originalLine(q) === line) return true;
      return ts.length ? (of.get(it) ?? []).some((t) => ts.includes(t)) : !q && !tp;
    });
    if (answered) continue;
    const { summary, body } = splitThread(post.text);
    out.push({ post, line, text: summary || (body.split('\n').map((l) => oneLine(plain(l))).find(Boolean) ?? '') });
  }
  return out;
}
