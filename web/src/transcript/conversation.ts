/** transcript/conversation.ts — what a Desk's chat keeps of its transcript (conversationItems), where a to-do item came
 *  from (todoSource), and what the latest reply suggests and the agent does now (latestSuggestions, latestActivity). */
import type { TimelineItem } from '../transcript.ts';
import { oneLine } from './markdown.ts';
import { fromTool, INJECTED_USER_TURN, made } from './notices.ts';
import { shows, splitPosts, splitSuggestions, splitThread } from './posts.ts';
import { originalLine, parseQuote, quoteLine } from './quotes.ts';

// Claude Code's AskUserQuestion result: `… "<question>"="<answer>", "<question>"="<answer>". …`
const ASK_ANSWER = /"((?:[^"\\]|\\.)*)"="((?:[^"\\]|\\.)*)"/g;
const unquote = (s: string): string => s.replace(/\\(.)/g, '$1');

/** What an AskUserQuestion result says was answered: the answer, or `question: answer` per line
 *  for several; null when it names none (refused, interrupted). */
export function askAnswer(text: string): string | null {
  const pairs = [...text.matchAll(ASK_ANSWER)].map((m) => [unquote(m[1]), unquote(m[2])]);
  if (!pairs.length) return null;
  return pairs.length === 1 ? pairs[0][1] : pairs.map(([q, a]) => `${q}: ${a}`).join('\n');
}

// a question's result when the user chose Chat about this: Claude Code's words for it (the bridge's
// /answer {chat}), recorded as a refused tool's are, the message alone as an error. It lists each
// question, `- "<question>"`, then `  Answer: <answer>` or `  (No answer provided)`.
const CHAT_ABOUT_IT = /^The user wants to clarify these questions\.\n/;
const CHAT_ANSWER = /^([\s\S]*)"\n {2}Answer: ([\s\S]*)$/; // an entry after its `\n- "`: a question may span lines
// a question's result when it was put off (the bridge's deferredMessage: the panel's Answer later, or a wake-up that waited behind it)
const DEFERRED = /^This question is deferred: /;

// a headless orchestrator's tools whose result shows as a [yoicks] notice: a worker started (its result says
// whether the first task reached it), a task sent to one, a worktree removed
const PROMPT_TOOL = 'mcp__yoicks__agent_prompt';
const NOTICE_TOOLS = new Set(['mcp__yoicks__agent_start', PROMPT_TOOL, 'mcp__yoicks__worktree_remove']);
const TASK_SHOWN = 50; // characters of a sent task's first line
// the orchestrator's to-do list: the items a call adds keep its tool_use id (their `source`), and the post after it is theirs
const TODO_TOOL = 'mcp__yoicks__todo';
const todoPosts = new WeakMap<TimelineItem, string[]>();
// the posts after a `todo` call that added items, and the last post of a message that ended with suggestions (its
// suggestions): what awaitingReply reads
export const todoAdded = new WeakSet<TimelineItem>();
export const suggested = new WeakMap<TimelineItem, string[]>();

export type ToolUse = Extract<TimelineItem, { kind: 'tool_use' }>;

/** The [yoicks] notice of a NOTICE_TOOLS call's result: the bridge's answer on one line, but for a task
 *  sent (agent_prompt, whose summary is `<name>: <the task's first line>`) `sent to <name>: <that line,
 *  cut short>`, or `not sent to <name>: <why>`. */
function toolNotice(call: ToolUse, text: string): string {
  const line = oneLine(text);
  if (call.name !== PROMPT_TOOL) return `[yoicks] ${line}`;
  const i = call.summary.indexOf(': ');
  const [name, first] = i < 0 ? [call.summary, ''] : [call.summary.slice(0, i), call.summary.slice(i + 2)];
  if (!/^delivered to /.test(line)) return `[yoicks] not sent to ${name}: ${line.replace(/^(?:not delivered to \S+|task not sent): /, '')}`;
  const task = [...first];
  return `[yoicks] sent to ${name}: ${task.length > TASK_SHOWN ? `${task.slice(0, TASK_SHOWN).join('').trimEnd()}…` : first}`;
}

/**
 * The desk (orchestrator) chat shows only the dialogue: the user's and the
 * assistant's own words (a message of several posts as that many: splitPosts),
 * and its questions (AskUserQuestion) with what the user
 * answered as their own bubble (Chat about this, and one put off: a [yoicks] notice), and what a
 * headless one did to its workers (NOTICE_TOOLS: a start, a task, a worktree removed)
 * as [yoicks] notices. Other tool
 * calls/results, thinking, subagent traffic and injected user turns are hidden.
 * `calls` (kept across appends: a call and its result arrive apart) maps those
 * calls' tool_use ids to their call; a post after `todo` calls is where their items came from (todoSource).
 */
export function conversationItems(items: TimelineItem[], calls = new Map<string, ToolUse>()): TimelineItem[] {
  const out: TimelineItem[] = [];
  for (const it of items) {
    if (it.sidechain) continue;
    const call = it.kind === 'tool_result' && it.forId !== null ? calls.get(it.forId) : undefined;
    if (it.kind === 'assistant') {
      const { text: said, suggestions } = splitSuggestions(it.text); // its suggestions are the composer's, not the chat's
      // a post that shows nothing (a tag alone, without a summary): none
      const posts = said.trim() ? splitPosts(said).filter(shows).map((text) => afterTodo(text === it.text ? it : { ...it, text }, calls)) : [];
      if (posts.length && suggestions.length) suggested.set(posts.at(-1)!, suggestions); // the block comes last (rules.md)
      out.push(...posts);
    }
    else if (it.kind === 'user' && (it.images?.length || !INJECTED_USER_TURN.test(it.text))) out.push(it); // an image's caption is the user's
    else if (it.kind === 'tool_use' && it.name === 'AskUserQuestion' && it.ask?.length) {
      calls.set(it.id, it);
      out.push(it);
    } else if (it.kind === 'tool_use' && NOTICE_TOOLS.has(it.name)) calls.set(it.id, it);
    else if (it.kind === 'tool_use' && it.name === TODO_TOOL) calls.set(`todo:${it.id}`, it); // apart: its result shows nothing
    else if (it.kind === 'tool_result' && call && NOTICE_TOOLS.has(call.name)) {
      out.push(made({ kind: 'user', text: toolNotice(call, it.text), sidechain: false, ts: it.ts }));
    } else if (it.kind === 'tool_result' && call && it.isError && CHAT_ABOUT_IT.test(it.text)) {
      // the answers given before it stay in the chat, `question: answer` a line (cut short: the entries before the cut)
      const given = it.text.split('\n- "').slice(1, it.truncated ? -1 : undefined).flatMap((e) => CHAT_ANSWER.exec(e)?.slice(1, 3).join(': ') ?? []).join('\n');
      if (given) out.push(made({ kind: 'user', text: given, sidechain: false, ts: it.ts }));
      out.push(made({ kind: 'user', text: '[yoicks] Chat about this', sidechain: false, ts: it.ts }));
    } else if (it.kind === 'tool_result' && call && it.isError && DEFERRED.test(it.text)) {
      out.push(made({ kind: 'user', text: '[yoicks] Answer later', sidechain: false, ts: it.ts }));
    } else if (it.kind === 'tool_result' && call) {
      const answer = it.truncated ? null : askAnswer(it.text); // cut short, it may name only some: shown as it is
      out.push(answer === null ? it : made({ kind: 'user', text: answer, sidechain: false, ts: it.ts }));
    }
  }
  return out;
}

// `post`, the first post after `todo` calls (in `calls`, across appends): theirs, and the calls placed
function afterTodo(post: TimelineItem, calls: Map<string, ToolUse>): TimelineItem {
  const ids = [...calls.values()].flatMap((c) => (c.name === TODO_TOOL ? c.id : []));
  // a call that adds items: its summary is its input's keys (internal/transcript/normalize.go's generic one), `add` among them
  if (ids.some((id) => calls.get(`todo:${id}`)?.summary.split(', ').includes('add'))) todoAdded.add(post);
  for (const id of ids) calls.delete(`todo:${id}`);
  if (ids.length) todoPosts.set(post, ids);
  return post;
}

/** Where the to-do items a `todo` call added came from in a Desk's chat (todoSource). */
export interface TodoSource {
  /** the quote lines (chat/Message.tsx's data-quote) of the posts to show, the best first (a question card: its call's id, its data-call) */
  lines: string[];
  /** the post after the call, the last of `lines` */
  post: TimelineItem;
}

/**
 * Where the to-do items a `todo` call added (`source`: its tool_use id, theirs) came from in a Desk's chat (`items`,
 * conversationItems'): the post after the call, but where its turn began with the user's Add to to-do, the post that
 * quoted first. Null where the chat doesn't have the call (a session before a Clear, a tail too short).
 * ponytail: a turn that ends on its call, with nothing said after it, gives it the next turn's post
 */
export function todoSource(items: TimelineItem[], source: string): TodoSource | null {
  const i = items.findIndex((it) => todoPosts.get(it)?.includes(source));
  const post = items[i];
  if (post?.kind !== 'assistant') return null;
  const { summary, body } = splitThread(post.text);
  const line = quoteLine('you', body.trim() ? body : summary); // as the chat quotes it: without its thread tag
  for (let j = i - 1; j >= 0; j--) { // the user's message its turn began with
    const it = items[j];
    if (it.kind !== 'user' || fromTool.has(it)) continue;
    const q = parseQuote(it.text);
    return { lines: q?.of === 'add' ? [originalLine(q), line] : [line], post };
  }
  return { lines: [line], post };
}

/** The suggestions of the latest reply, folded over newly arrived items (`prev`: the previous result): an assistant
 *  message's own ([] without a block), and none once anything follows it (a tool call: the turn went on; a user turn:
 *  the user's message, a `[yoicks]` one). */
export function latestSuggestions(items: TimelineItem[], prev: string[]): string[] {
  let cur = prev;
  for (const it of items) {
    if (it.sidechain) continue;
    if (it.kind === 'assistant') cur = splitSuggestions(it.text).suggestions;
    else if (it.kind === 'user' || it.kind === 'tool_use') cur = [];
  }
  return cur;
}

/**
 * What the agent is doing right now, folded over newly arrived items: its latest
 * tool call since it last spoke (an MCP tool by its own name: agent_read, not
 * mcp__yoicks__agent_read), or null (thinking / writing). Pass the previous
 * result as `prev` so appends continue from it.
 */
export function latestActivity(items: TimelineItem[], prev: string | null): string | null {
  let cur = prev;
  for (const it of items) {
    if (it.sidechain) continue;
    if (it.kind === 'tool_use') {
      const name = it.name.replace(/^mcp__.+?__/, '');
      cur = it.summary ? `${name} ${it.summary}` : name;
    } else if (it.kind === 'assistant' || it.kind === 'user') cur = null;
  }
  return cur;
}
