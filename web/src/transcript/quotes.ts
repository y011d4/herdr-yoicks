/** transcript/quotes.ts — the quote, topic and repository lines a Desk's message starts with: made (quoteLine, todoQuote,
 *  agentQuote, pageQuote, topicLine, repoLine) and read back (parseQuote, parseTopic, parseRepo). */
import { cut, oneLine, plain } from './markdown.ts';

// A reply (a Desk's Reply on a message, or Ask on a to-do item, an agent or an HTML page): the message sent starts with one quote line,
// a Markdown blockquote the orchestrator reads as it is, then a blank line and the user's words. The line
// names what it quotes (`of`), and the chat finds a message's original by it (chat/Message.tsx's data-quote). Add to to-do on
// an orchestrator's message sends its line alone (`add`): rules.md has the orchestrator put what it asks of the user on
// the to-do list.
type Asked = 'todo' | 'agent' | 'page';
export type QuoteOf = 'you' | 'me' | 'notice' | Asked | 'add';
/** What a row's Ask the orchestrator quotes, no message of the chat, as the composer calls it. */
export const ASKED: Partial<Record<QuoteOf, string>> = { todo: 'to-do', agent: 'agent', page: 'page' } satisfies Record<
  Asked,
  string
>;
export const QUOTE_HEAD: Record<QuoteOf, string> = {
  you: 'Replying to your message', // the orchestrator's
  me: 'Replying to my message', // the user's
  notice: 'Replying to this notice', // the bridge's [yoicks] line
  todo: 'To-do',
  agent: 'Agent',
  page: 'Page',
  add: 'Add to to-do', // an orchestrator's message, to the to-do list
};
const QUOTE_OF = new Map(Object.entries(QUOTE_HEAD).map(([of, head]) => [head, of as QuoteOf]));
const HEADS = Object.values(QUOTE_HEAD).join('|');
const QUOTE_RE = new RegExp(`^> (${HEADS}): (.+)(?:\\n\\n|\\n?$)`);
// where a message starts in a user turn after another's end, a line break between them: at its quote line, or with none at
// its topic's or repository's (which a quote line comes before with a blank line between), or after an Add to to-do line,
// always sent alone
const NEXT_SENT = new RegExp(
  `\\n(?=> (?:${HEADS}): )|(?<!\\n)\\n(?=> (?:Reading|Repository): )|(?<=^> ${QUOTE_HEAD.add}: .*)\\n(?=.)`,
  'm',
);
const EXCERPT = 100; // characters of the quoted message, on one line

/** The messages of a user turn, each as it was sent: Claude Code (2.1.357) joins those sent as it wrote its reply into one. */
export const splitSent = (text: string): string[] => text.split(NEXT_SENT);

const TODO_WORKER = / \(id \S+, worker ([a-z][a-z0-9_-]{0,31})(?:, \S+)?\)$/; // its last group, todoQuote's

/** The quote line of a message: its text on one line, as it reads (a notice's: as it is, the chat shows it so), cut short. */
export function quoteLine(of: Exclude<QuoteOf, Asked>, text: string): string {
  const shown = (of === 'notice' ? '' : oneLine(plain(text))) || oneLine(text); // nothing shown (an empty code block): its text
  return `> ${QUOTE_HEAD[of]}: ${cut(shown, EXCERPT)}`;
}

/** The quote line of a to-do item: its text, then its id (the orchestrator's `todo` knows it by it), worker and link. */
export function todoQuote(item: { id: string; text: string; agent: string | null; url: string | null }): string {
  const more = [`id ${item.id}`, ...(item.agent ? [`worker ${item.agent}`] : []), ...(item.url ? [item.url] : [])];
  return `> ${QUOTE_HEAD.todo}: ${oneLine(item.text)} (${more.join(', ')})`;
}

/** The quote line of an agent: its name and purpose, then its pane id (the orchestrator's agent_get finds it by it, as by
 *  its herdr name) and status. */
export function agentQuote(a: { name: string; purpose: string | null; paneId: string; status: string }): string {
  return `> ${QUOTE_HEAD.agent}: ${oneLine(a.name)}${a.purpose ? ` — ${oneLine(a.purpose)}` : ''} (pane ${a.paneId}, ${a.status})`;
}

/** The quote line of an HTML page: its title, which is the page's own words, on one line, then its id (the orchestrator's `page`
 *  lists it by it, with who made it). */
export const pageQuote = (p: { id: string; title: string }): string =>
  `> ${QUOTE_HEAD.page}: ${oneLine(p.title)} (id ${p.id})`;

export interface Quote {
  of: QuoteOf;
  /** the line as sent (an original's data-quote is the same line) */
  line: string;
  /** what it shows of the original: its excerpt (a to-do item's text or a page's title, without its id; an agent's name and purpose) */
  excerpt: string;
  /** the user's words after it */
  body: string;
}

// The repository a Desk's message is about (the composer's picker): one line after its quote line (if any), before the
// user's words, which the orchestrator's rules read as where that message's work happens.
const REPO_RE = /^> Repository: (.+)(?:\n\n|\n?$)/;

/** The line that names the repository at `path`. */
export const repoLine = (path: string): string => `> Repository: ${path}`;

/** The repository `text` (a message's words, after its quote) names first, and the words after it; or null. */
export function parseRepo(text: string): { path: string; body: string } | null {
  const m = REPO_RE.exec(text);
  return m ? { path: m[1], body: text.slice(m[0].length) } : null;
}

// The topic the user was reading as they wrote a Desk's message (sent while its chat was filtered to one: the composer's
// chip): one line after its quote line (if any), before its repository's. A hint rules.md has the orchestrator weigh, never
// the message's topic: topicItems files it by its answer. An older app's `> Topic:` line reads the same.
const TOPIC_RE = /^> (?:Reading|Topic): ([a-z][a-z0-9_-]{0,47})(?: — .*)?(?:\n\n|\n?$)/;

/** A topic a message can name: a slug, as a tag writes it (a worker's own topic is its name, which may be a tab's title). */
export const isTopicSlug = (s: string): boolean => /^[a-z][a-z0-9_-]{0,47}$/.test(s);

/** The line that says topic `slug` was being read, with its latest summary. */
export const topicLine = (slug: string, summary: string): string =>
  `> Reading: ${slug}${summary ? ` — ${oneLine(summary)}` : ''}`;

/** The topic `text` (a message's words, after its quote) names first, and the words after it; or null. */
export function parseTopic(text: string): { slug: string; body: string } | null {
  const m = TOPIC_RE.exec(text);
  return m ? { slug: m[1], body: text.slice(m[0].length) } : null;
}

/** `text`, a message as sent, without the topic line it was sent reading (the user's Copy of it: what they wrote). */
export function withoutTopic(text: string): string {
  const q = parseQuote(text);
  const quoted = q ? q.body : text; // a suffix of text: the topic line starts where it does
  const t = parseTopic(quoted);
  return t ? text.slice(0, text.length - quoted.length) + t.body : text;
}

// An older app's reply in a worker's thread that its Desk's chat showed too: one line after its agent quote, never shown
const ALSO_RE = /^> Also in the Desk chat(?:\n\n|\n?$)/;

// `s` without its last group, ` (id …)` or ` (pane …)` (`open`), as / \(id [^)]*\)$/ cut it: the first `open` after
// the `)` before the last. Found so in one pass: that regex read the rest of a long line again from each `open` in it.
const cutGroup = (s: string, open: string): string => {
  const i = s.endsWith(')') ? s.indexOf(open, s.lastIndexOf(')', s.length - 2) + 1) : -1;
  return i < 0 ? s : s.slice(0, i);
};

/** The quote a message starts with, or null. */
export function parseQuote(text: string): Quote | null {
  const m = QUOTE_RE.exec(text);
  if (!m) return null;
  const of = QUOTE_OF.get(m[1])!;
  const excerpt = ASKED[of] ? cutGroup(m[2], of === 'agent' ? ' (pane ' : ' (id ') : m[2];
  const body = text.slice(m[0].length);
  return { of, line: `> ${m[1]}: ${m[2]}`, excerpt, body: of === 'agent' ? body.replace(ALSO_RE, '') : body };
}

/** The worker a message's quote names (an agent's, a to-do item's that has one), if any: its topic until an answer gives one (topicItems). */
export function quotedWorker(q: Quote | null): string | undefined {
  return q?.of === 'agent' ? q.excerpt.split(' — ')[0] : q?.of === 'todo' ? TODO_WORKER.exec(q.line)?.[1] : undefined;
}

/** The data-quote of the message `q` quotes (chat/Message.tsx): its line, but an Add to to-do's is its orchestrator's message's Reply line. */
export const originalLine = (q: Quote): string => (q.of === 'add' ? `> ${QUOTE_HEAD.you}: ${q.excerpt}` : q.line);
