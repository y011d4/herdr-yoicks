/**
 * transcript.ts — Claude Code's transcript items (TimelineItem) for the chat view, pure: the markdown
 * of its prose as escaped HTML (renderMarkdown, inlineMarkdown), the [yoicks] notices of a user turn,
 * what a Desk's chat keeps (conversationItems, latestActivity), and its posts' topic (or older thread) tags and the topics
 * they make (splitThread, topicItems). chat/ChatLog.tsx draws the items;
 * pane-view.ts owns the container and its live updates.
 *
 * TimelineItem mirrors the Go bridge's (internal/model/types.go): the two share
 * only the wire contract (same rule as types.ts). Keep the two in sync.
 */

export interface TodoEntry {
  content: string;
  status: string;
}

export interface AskOption {
  label: string;
  description: string;
  // what the option looks like (code, a layout), as the model wrote it: shown as text, never HTML
  preview?: string;
}

export interface AskQuestion {
  question: string;
  header: string;
  multiSelect: boolean;
  options: AskOption[];
}

export type TimelineItem =
  // images: the ones sent with it, as data: URLs (absent when none); id: its line's uuid (absent when none), a headless
  // orchestrator's outbox entry's
  | { kind: 'user'; text: string; images?: string[]; id?: string; sidechain: boolean; ts: number | null }
  | { kind: 'assistant'; text: string; sidechain: boolean; ts: number | null }
  | { kind: 'thinking'; text: string; truncated: boolean; sidechain: boolean; ts: number | null }
  | { kind: 'tool_use'; id: string; name: string; summary: string; todos: TodoEntry[] | null; ask: AskQuestion[] | null; sidechain: boolean; ts: number | null }
  | { kind: 'tool_result'; forId: string | null; text: string; truncated: boolean; isError: boolean; sidechain: boolean; ts: number | null };

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// Only http(s) links become anchors; anything else (javascript:, data:, mailto:,
// relative paths) is left as literal text so a transcript can't smuggle a
// script-URL into an href. `url` arrives already HTML-escaped.
function safeUrl(url: string): string | null {
  return /^https?:\/\//i.test(url) ? url : null;
}

// A bare http(s) URL in escaped text: printable ASCII except `&` (only as `&amp;`) and `\`,
// so it ends at whitespace, `&lt;`/`&gt;`/`&quot;`, a stash placeholder, and at any
// non-ASCII character: Japanese around it (「詳細はhttps://a.b/cを見て。」) stays text.
// ponytail: a raw non-ASCII path (https://ja.wikipedia.org/wiki/東京) links only up to its
// first non-ASCII character; percent-encoded paths link whole.
const BARE_URL_RE = /https?:\/\/(?:&amp;|[\x21-\x25\x27-\x5b\x5d-\x7e])+/gi;

// GFM's autolink tail: trailing punctuation, a trailing `&`, and a `)`/`]` the URL
// doesn't open itself aren't part of it ("(see https://a.b/c).", "**https://a.b**").
function trimUrlTail(url: string): string {
  for (;;) {
    const t = url.replace(/(?:[.,:;!?*_~']|&amp;)+$/, '');
    const close = t.slice(-1);
    const open = close === ')' ? '(' : close === ']' ? '[' : '';
    if (!open || t.split(close).length <= t.split(open).length) return t;
    url = t.slice(0, -1);
  }
}

// Emphasis on already-escaped text: ~~del~~, **bold**, __bold__, *em*, _em_.
// Bold runs before italic so `**x**` isn't mis-split. `_` emphasis is guarded by
// word boundaries so snake_case in prose survives.
function emphasis(s: string): string {
  return s
    .replace(/~~([^~\n]+)~~/g, '<del>$1</del>')
    .replace(/\*\*([^*\n]+?)\*\*/g, '<strong>$1</strong>')
    .replace(/__([^_\n]+?)__/g, '<strong>$1</strong>')
    .replace(/\*(?!\s)([^*\n]+?)(?<!\s)\*/g, '<em>$1</em>')
    .replace(/(^|[^\w])_(?!\s)([^_\n]+?)(?<!\s)_(?![\w])/g, '$1<em>$2</em>');
}

// Inline markdown on raw text: escape, then `code`, [links] and bare URLs (protected
// from emphasis via placeholders), then emphasis. Returns HTML with no line handling.
function renderInline(raw: string): string {
  const stash: string[] = [];
  const put = (html: string): string => `\\u0000${stash.push(html) - 1}\\u0000`;
  const link = (href: string, html: string): string =>
    put(`<a class="chat-link" href="${href}" target="_blank" rel="noopener noreferrer">${html}</a>`);
  const s = escapeHtml(raw.replace(/\\u0000/g, '')) // strip the placeholder sentinel from input
    .replace(/(?<!`)(`+)(?!`)([^\n]+?)(?<!`)\1(?!`)/g, (_m, _run, c) => put(`<code>${c}</code>`)) // closed by a run as long (CommonMark)
    .replace(/\[([^\]\n]+)\]\(([^)\s]+)\)/g, (m, text, url) => {
      const href = safeUrl(url);
      return href ? link(href, emphasis(text)) : m;
    })
    .replace(BARE_URL_RE, (m) => {
      const url = trimUrlTail(m);
      return /\/\/./.test(url) ? link(url, url) + m.slice(url.length) : m;
    });
  // Restore looped, not single-pass: a stashed link/code span can itself contain
  // a lower-indexed placeholder (e.g. `code` inside link text). Each pass resolves
  // one nesting level; indices only decrease, so it terminates.
  let out = emphasis(s);
  while (/\\u0000\d+\\u0000/.test(out)) {
    out = out.replace(/\\u0000(\d+)\\u0000/g, (_m, i) => stash[Number(i)] ?? '');
  }
  return out;
}

/** Inline-only markdown that preserves line breaks (the thinking block), as HTML: escaped, as renderMarkdown's. */
export function inlineMarkdown(s: string): string {
  return renderInline(s).replace(/\n/g, '<br>');
}

const LIST_RE = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
const HR_RE = /^ {0,3}([-*_])[ \t]*(\1[ \t]*){2,}$/;

interface ListItem { indent: number; ordered: boolean; content: string; }

// A line that ends the current paragraph because it opens a different block.
function isBlockStart(line: string): boolean {
  return /^ {0,3}#{1,6}\s/.test(line) || /^ {0,3}>/.test(line) || HR_RE.test(line) || LIST_RE.test(line);
}

// Build nested <ul>/<ol> from a flat, indent-tagged item list. Items deeper than
// the current level are attached inside the preceding <li>.
function buildList(items: ListItem[], start: number, indent: number): { html: string; next: number } {
  const ordered = items[start].ordered;
  let html = ordered ? '<ol class="chat-ol">' : '<ul class="chat-ul">';
  let i = start;
  while (i < items.length && items[i].indent >= indent) {
    if (items[i].indent > indent) {
      const nested = buildList(items, i, items[i].indent);
      html = html.replace(/<\/li>$/, `${nested.html}</li>`);
      i = nested.next;
      continue;
    }
    html += `<li>${items[i].content}</li>`;
    i++;
  }
  return { html: html + (ordered ? '</ol>' : '</ul>'), next: i };
}

function splitRow(line: string): string[] {
  return line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
}

// A GFM table: header row + `---|:--:` separator + body rows. Returns null if the
// separator doesn't line up, so the caller falls back to paragraph rendering.
function renderTable(lines: string[], start: number): { html: string; next: number } | null {
  const sep = lines[start + 1];
  if (!/^ {0,3}\|?[ \t]*:?-+:?[ \t]*(\|[ \t]*:?-+:?[ \t]*)+\|?[ \t]*$/.test(sep)) return null;
  const header = splitRow(lines[start]);
  const align = splitRow(sep).map((c) => {
    const l = c.startsWith(':'), r = c.endsWith(':');
    return l && r ? ' style="text-align:center"' : r ? ' style="text-align:right"' : l ? ' style="text-align:left"' : '';
  });
  let i = start + 2;
  const rows: string[][] = [];
  while (i < lines.length && lines[i].includes('|') && lines[i].trim() !== '' && !isBlockStart(lines[i])) {
    rows.push(splitRow(lines[i]));
    i++;
  }
  const th = header.map((c, k) => `<th${align[k] ?? ''}>${renderInline(c)}</th>`).join('');
  const body = rows
    .map((r) => `<tr>${header.map((_c, k) => `<td${align[k] ?? ''}>${renderInline(r[k] ?? '')}</td>`).join('')}</tr>`)
    .join('');
  return { html: `<div class="chat-table-wrap"><table class="chat-table"><thead><tr>${th}</tr></thead><tbody>${body}</tbody></table></div>`, next: i };
}

// Parse a fence-free text region into block-level HTML: headings, lists,
// blockquotes (recursive), tables, horizontal rules, and paragraphs.
function renderBlocks(text: string): string {
  const lines = text.split('\n');
  let html = '';
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (/^\s*$/.test(line)) { i++; continue; }

    const h = /^ {0,3}(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
    if (h) {
      const lvl = h[1].length;
      html += `<h${lvl} class="chat-h chat-h${lvl}">${renderInline(h[2])}</h${lvl}>`;
      i++;
      continue;
    }

    if (HR_RE.test(line)) { html += '<hr class="chat-hr">'; i++; continue; }

    if (/^ {0,3}>/.test(line)) {
      const quote: string[] = [];
      while (i < lines.length && /^ {0,3}>/.test(lines[i])) {
        quote.push(lines[i].replace(/^ {0,3}>[ \t]?/, ''));
        i++;
      }
      html += `<blockquote class="chat-quote">${renderMarkdown(quote.join('\n'))}</blockquote>`;
      continue;
    }

    if (line.includes('|') && i + 1 < lines.length) {
      const table = renderTable(lines, i);
      if (table) { html += table.html; i = table.next; continue; }
    }

    if (LIST_RE.test(line)) {
      const items: ListItem[] = [];
      while (i < lines.length) {
        const m = LIST_RE.exec(lines[i]);
        if (m) {
          items.push({ indent: m[1].replace(/\t/g, '  ').length, ordered: /\d/.test(m[2]), content: renderInline(m[3]) });
          i++;
        } else if (items.length && /^\s+\S/.test(lines[i])) {
          items[items.length - 1].content += ` ${renderInline(lines[i].trim())}`; // lazy continuation
          i++;
        } else {
          break;
        }
      }
      // Emit one list per indentation run, following buildList's returned `next`,
      // so a leading-indented item that later dedents (e.g. "  - a" then "- b")
      // doesn't drop the items buildList stops before.
      let start = 0;
      while (start < items.length) {
        const built = buildList(items, start, items[start].indent);
        html += built.html;
        start = built.next;
      }
      continue;
    }

    // this line at least: one that only looks like a block's start (a heading with a U+2028 in it, which the
    // heading's own pattern doesn't take) would otherwise never be passed
    const para: string[] = [lines[i++]];
    while (i < lines.length && !/^\s*$/.test(lines[i]) && !isBlockStart(lines[i])) {
      para.push(lines[i]);
      i++;
    }
    html += `<p class="chat-p">${renderInline(para.join('\n')).replace(/\n/g, '<br>')}</p>`;
  }
  return html;
}

// A fenced code block's opening line, as CommonMark's: three or more backticks or tildes (indented any amount, or after
// a list item's marker: in a list item), a backtick one's info string without a backtick. [1] what comes before it (its
// indent: the list item's), [2] the fence, [3] the info string
const FENCE = /^([ \t]*(?:(?:[-*+]|\d+[.)])[ \t]+)?)(`{3,}(?!.*`)|~{3,})(.*)$/s;
// only a line of the fence's own character, at least as many and nothing else, closes it, indented at most 3 more
const closes = (open: RegExpExecArray, line: string): boolean => {
  const t = line.trim();
  return t.length >= open[2].length && t === open[2][0].repeat(t.length) && line.search(/\S/) <= open[1].length + 3;
};

/** `text`'s lines in runs: each fenced code block's, its fences included (`open`: its opening line's FENCE match; one
 *  never closed runs to the end), and those between them (`open` null). What reads a message's markup reads only the
 *  latter (renderMarkdown, splitPosts, splitSuggestions); joined with '\n', the lines are `text` again. */
function fenceRuns(text: string): { open: RegExpExecArray | null; lines: string[] }[] {
  const runs: { open: RegExpExecArray | null; lines: string[] }[] = [];
  let open: RegExpExecArray | null = null;
  for (const line of text.split('\n')) {
    const block: RegExpExecArray | null = open ?? FENCE.exec(line);
    open = block && (block !== open || !closes(block, line)) ? block : null;
    const run = runs.at(-1);
    if (run && run.open === block) run.lines.push(line);
    else runs.push({ open: block, lines: [line] });
  }
  return runs;
}

// Full-ish markdown for chat prose: fenced code blocks are kept verbatim in
// <pre>, in a box of their own (the chat puts their Copy in it, shown on its hover: group/code); every other region is block-parsed. Dependency-free and XSS-safe (all
// text is escaped before formatting; only http(s) links become anchors).
export function renderMarkdown(src: string): string {
  let html = '';
  let text = ''; // what comes before the next code block
  for (const { open, lines } of fenceRuns(src.replace(/\\u0000/g, ''))) {
    if (!open) { text += lines.join('\n'); continue; }
    // a list item's marker before it is its bullet, in that list (as before)
    html += renderBlocks(text + (open[1].trim() ? `\n${open[1]}` : ''));
    text = '';
    // without its fences' lines (one never closed has no closing one)
    let body = lines.slice(1, lines.length > 1 && closes(open, lines.at(-1)!) ? -1 : undefined).join('\n');
    // a fence indented on its line (a list item's) is indented that much in each line: as CommonMark, that much off
    const indent = open[1].length;
    if (indent) body = body.replace(new RegExp(`^[ \\t]{1,${indent}}`, 'gm'), '');
    const first = open[3].trim();
    const lang = /^[\w+.-]+$/.test(first) ? ` data-lang="${escapeHtml(first)}"` : '';
    html += `<div class="chat-code-box group/code"><pre class="chat-code"${lang}><code>${escapeHtml(body)}</code></pre></div>`;
  }
  return html + renderBlocks(text);
}

// the bridge writes each of its lines at a line's start: an indented one is the user's (a list item's, a quote's)
const YOICKS_NOTICE = /^\[yoicks\] /;
// a notice about a worker, named as herdr names agents: its status change (`<name>: <from> → <to>`), start
// (`started <name> (pane …`) or task (`sent to <name>: …`, `not sent to <name>: …`); the name is a button that
// opens it (chat/ChatLog.tsx's Notice): [1] what comes before it, [2] the name, [3] the rest
export const WORKER_NOTICE = /^(\[yoicks\] (?:started |(?:not )?sent to )?)([a-z][a-z0-9_-]{0,31})((?:: | \(pane ).*)$/s;
// a schedule's wake-up (schedule.go's scheduleMessage): the user's instruction, each later line of it a `[yoicks] | …`
export const INSTRUCTION = /^\[yoicks\] the user's instruction for it: /;
const INSTRUCTION_MORE = /^\[yoicks\] \|(?: |$)/;

// the user items conversationItems makes from a tool's result (a notice, an answer): no turn of their own
const fromTool = new WeakSet<TimelineItem>();
const made = (it: TimelineItem): TimelineItem => (fromTool.add(it), it);

// The user turn Claude Code writes where a turn was interrupted (■, Esc): never the user's words
const INTERRUPTED = /^\[Request interrupted by user(?: for tool use)?\]$/;
/** Whether `it` is that turn (those very words as an image's caption, or as a question's answer, are the user's). */
export const isInterrupt = (it: TimelineItem): boolean =>
  it.kind === 'user' && !it.images?.length && !fromTool.has(it) && INTERRUPTED.test(it.text.trim());
// where a compaction cut the conversation, or a /compact failed (the bridge's lines at the transcript's own: chat/ChatLog.tsx's
// divider): Claude Code's own, mid-turn, is no turn's start
export const COMPACTION = /^\[yoicks\] (?:compacted(?<auto> automatically)?|compaction (?<failed>failed)(?:: (?<why>[\s\S]*))?)$/;

/** What an interrupt did to a chat's item: 'sent', the user's message it cut short; 'reply', the last thing said in
 *  answer to it; 'mark', the interrupt's own line when the item right over it says so already. */
export type Cut = 'sent' | 'reply' | 'mark';

/**
 * What each interrupt in `items` (a chat's, as it shows them) cut short, by index. Going back from the interrupt:
 * the last thing the assistant said is the reply cut off, and the first message of the user's own is the one
 * interrupted (the one a Desk's ■ gives back to the composer), past whatever the turn did in between (tools, a
 * line made from a tool's result, a compaction's). That message ends the search: a [yoicks] line that began the turn
 * (a wake-up), a turn Claude Code wrote itself (a background task's event) or an earlier interrupt ends it with no message. The interrupt's own line is kept only where the item right
 * over it carries neither mark (a turn's tools between them, or nothing marked).
 */
export function cuts(items: TimelineItem[]): Map<number, Cut> {
  const out = new Map<number, Cut>();
  items.forEach((it, i) => {
    if (!isInterrupt(it)) return;
    let said = false;
    for (let j = i - 1; j >= 0; j--) {
      const p = items[j];
      if (p.sidechain) continue;
      if (p.kind === 'assistant' && !said) out.set(j, 'reply');
      said ||= p.kind === 'assistant';
      if (p.kind !== 'user' || fromTool.has(p)) continue;
      const pictured = !!p.images?.length; // its words are a caption then: the user's, whatever they say
      if (!pictured && COMPACTION.test(p.text)) continue;
      if (pictured || (!isInterrupt(p) && !INJECTED_USER_TURN.test(p.text) && splitNotices(p.text).body)) out.set(j, 'sent');
      break;
    }
    const over = out.get(i - 1);
    if (over === 'sent' || over === 'reply') out.set(i, 'mark');
  });
  return out;
}

/**
 * A user turn's leading and trailing `[yoicks] …` lines (the bridge's own word to a headless
 * orchestrator: a worker's status change or start, a restart), apart from the user's own words
 * between them: one turn can hold both (a notice pasted into a message, say). A schedule's instruction is one notice,
 * its lines as the user wrote them (INSTRUCTION).
 */
export function splitNotices(text: string): { before: string[]; body: string; after: string[] } {
  const lines = text.split('\n');
  const edge = (l: string): boolean => YOICKS_NOTICE.test(l) || !l.trim();
  let a = 0;
  let b = lines.length;
  while (a < b && edge(lines[a])) a++;
  while (b > a && edge(lines[b - 1])) b--;
  const notices = (ls: string[]): string[] => ls.filter((l) => YOICKS_NOTICE.test(l)).map((l) => l.trim()).reduce<string[]>((out, l) => {
    if (INSTRUCTION_MORE.test(l) && INSTRUCTION.test(out.at(-1) ?? '')) out[out.length - 1] += `\n${l.replace(INSTRUCTION_MORE, '')}`;
    else out.push(l);
    return out;
  }, []);
  return { before: notices(lines.slice(0, a)), body: lines.slice(a, b).join('\n'), after: notices(lines.slice(b)) };
}

// a worker's status change, as the bridge wakes its Desk with it (mcp.go's settle): `[yoicks] <name>: <from> → <to>`
const STATUS_NOTICE = /^\[yoicks\] ([a-z][a-z0-9_-]{0,31}): [a-z]+ → ([a-z]+)/;

/**
 * Where a Desk's chat (`items`) last told each worker's status, for those it last told turned blocked: by item index, the
 * positions of those lines among its notices (splitNotices' before, then after). The chat's card of what the worker
 * waits on goes under that line alone (chat/ChatLog.tsx's WorkerAsks), not under an earlier wait's.
 */
export function lastBlocked(items: TimelineItem[]): Map<number, number[]> {
  const last = new Map<string, [number, number] | null>();
  items.forEach((it, i) => {
    if (it.kind !== 'user') return;
    const { before, after } = splitNotices(it.text);
    [...before, ...after].forEach((l, j) => {
      const m = STATUS_NOTICE.exec(l);
      if (m) last.set(m[1], m[2] === 'blocked' ? [i, j] : null);
    });
  });
  const out = new Map<number, number[]>();
  for (const at of last.values()) if (at) out.set(at[0], [...(out.get(at[0]) ?? []), at[1]]);
  return out;
}

// User turns Claude Code writes itself: background-task wakeups, reminders, slash
// commands and their output, `!` shell runs. (`<pasted_content>` is the user's
// own paste, so it stays.)
const INJECTED_USER_TURN = /^\s*<(task-notification|system-reminder|local-command-[\w-]+|command-(name|message|args)|bash-(input|stdout|stderr))>/;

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
const todoAdded = new WeakSet<TimelineItem>();
const suggested = new WeakMap<TimelineItem, string[]>();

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

// a line of `---` alone (three or more) with a blank line (or the message's end) on both sides: where an orchestrator's
// message ends one post and begins the next (orchestrator/rules.md tells it so, and it is what a model writes between
// topics anyway). Markdown's rule there, so where nothing cuts (a pane's chat, an older build) it reads as one. With
// text right over it, it is a heading's underline (or front matter's end), and stays; `***` and `___` stay rules too.
const POST_BREAK = /^ {0,3}-{3,}[ \t]*$/;
const blank = (line: string | undefined): boolean => !line?.trim();

/**
 * An orchestrator's message as its posts: one per topic, each its own message in the Desk's chat (its own Reply,
 * Copy and time), cut at the POST_BREAK lines outside a code block. One without such a line is itself, as it is;
 * a post with no words is none.
 */
export function splitPosts(text: string): string[] {
  const posts: string[][] = [[]];
  const runs = fenceRuns(text);
  const fenced = runs.flatMap((r) => r.lines.map(() => !!r.open)); // each line's: as renderMarkdown reads them
  const lines = runs.flatMap((r) => r.lines);
  for (const [i, line] of lines.entries()) {
    if (!fenced[i] && POST_BREAK.test(line) && blank(lines[i - 1]) && blank(lines[i + 1])) posts.push([]);
    else posts.at(-1)!.push(line);
  }
  return posts.length === 1 ? [text] : posts.map((p) => p.join('\n').trim()).filter(Boolean);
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
  /** the quote lines (chat/ChatLog.tsx's data-quote) of the posts to show, the best first (a question card: its call's id, its data-call) */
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

// What the orchestrator suggests the user send next (rules.md): a hidden block at the very end of its message,
// `<!-- suggest`, then one suggestion a line (a list's `- ` is let pass), then `-->`. A Desk's chat never shows it; the
// Desk offers them over its composer. At most 3, each one line of at most SUGGESTION_MAX characters. Forgiving where a
// reply has more than one (a block under each of its posts): each ends at its own first `-->`, every one is hidden, and
// the last one's are offered, as rules.md has the block come last (a union cut at 3 could halve the pick it ends on).
// One inside a code block is the code's (fenceRuns).
const SUGGEST_RE = /[ \t]*<!--[ \t]*suggest[ \t]*\n([\s\S]*?)-->[ \t]*/g;
const NOT_A_SUGGESTION = /^(?:<!--|[-*_=<>!\s]*$)/; // a blank line, a rule (`---`), an arrow, a comment's opening
const SUGGESTION_MAX = 60;

/** A message's text without its suggestions' blocks, and the last block's suggestions ([]: none). */
export function splitSuggestions(text: string): { text: string; suggestions: string[] } {
  let last: RegExpExecArray | undefined;
  const rest = fenceRuns(text).map(({ open, lines }) => {
    const run = lines.join('\n');
    if (open) return run;
    last = [...run.matchAll(SUGGEST_RE)].at(-1) ?? last;
    return run.replace(SUGGEST_RE, '');
  }).join('\n');
  if (!last) return { text, suggestions: [] };
  const lines = last[1].split('\n').map((l) => l.replace(/^\s*[-*]\s+/, '').trim()).filter((l) => !NOT_A_SUGGESTION.test(l) && [...l].length <= SUGGESTION_MAX);
  return { text: rest.trimEnd(), suggestions: [...new Set(lines)].slice(0, 3) };
}

// What a Desk's post is about (an older orchestrator/rules.md's tag): a hidden first line, `<!-- thread <name>[, <name>…][: <summary>] -->`,
// the workers it is about by their herdr names and, for what the user must know, that in one line (it may hold `:` and
// `,`: the names end at the first `:`). The chat never shows the line. One of that shape whose names don't read (none,
// one that isn't a herdr name, a full-width `：`) names nobody: the post is the chat's, as any untagged one, and the tag's
// words are its summary, so a post that was the tag alone still shows them (fail open: a wrong tag loses nothing).
// Only the first line: a tag further down is a comment line as any other (COMMENT_LINE), naming nobody.
// The topic tag, `<!-- topic <slug> [(<name>, …)][: <summary>] -->`, names the work it is about first (a short slug, kept
// across the workers that take it on), then those workers, if any; the thread tag is read as before (its workers'
// topics: topicItems).
const THREAD_RE = /^[ \t]*<!--[ \t]*(thread|topic)\b((?:(?!-->).)*)-->[ \t\r]*$/; // up to its first `-->`, nothing after it
const TOPIC_HEAD = /^([a-z][a-z0-9_-]{0,47})(?:[ \t]*\(([^)]*)\))?$/; // `<slug>` or `<slug> (<name>, …)`
const HERDR_NAME = /^[a-z][a-z0-9_-]{0,31}$/;
// a line that is an HTML comment alone, outside a code block: markdown's, never shown (a tag further down, a stray
// `<!-- suggest … -->`); one a line shares with text, or over several lines, stays as written (fail open). A blank line
// takes its place, so the block it ends (a paragraph, a quote) still ends there, as in CommonMark; one indented under a
// list item is the item's, whose list goes on past it: no line
const COMMENT_LINE = /^[ \t]*<!--(?:(?!-->).)*-->[ \t\r]*$/;
const uncommented = (text: string): string => fenceRuns(text).flatMap(({ open, lines }) => {
  if (open) return lines;
  let item = false; // the line over it is a list item's: its marker's, or one indented under it (renderBlocks' list)
  return lines.flatMap((l) => {
    if (!COMMENT_LINE.test(l)) {
      item = (LIST_RE.test(l) && !HR_RE.test(l)) || (item && /^\s+\S/.test(l));
      return [l];
    }
    if (item && /^[ \t]/.test(l)) return [];
    item = false;
    return [''];
  });
}).join('\n');

interface ThreadTag {
  /** the workers it is about ([]: none, or its tag didn't read) */
  names: string[];
  /** its one line for the chat ('': none) */
  summary: string;
  /** the post without its tag line and its other comment lines (COMMENT_LINE) */
  body: string;
  /** a topic tag's slug (a thread tag has none) */
  topic?: string;
}

/** A post's (splitPosts') thread or topic tag, and the post without it. */
export function splitThread(text: string): ThreadTag {
  const post = text.trimStart();
  const nl = post.indexOf('\n');
  const m = THREAD_RE.exec(nl < 0 ? post : post.slice(0, nl));
  if (!m) return { names: [], summary: '', body: uncommented(text) };
  const body = nl < 0 ? '' : uncommented(post.slice(nl + 1)).replace(/^(?:[ \t]*\n)+/, ''); // its blank lines under the tag
  const colon = m[2].indexOf(':');
  const head = colon < 0 ? m[2] : m[2].slice(0, colon);
  const topic = m[1] === 'topic' ? TOPIC_HEAD.exec(head.trim()) : null;
  const listed = m[1] === 'thread' ? head : topic?.[2];
  const names = listed === undefined ? [] : [...new Set(listed.split(',').map((n) => n.trim()))];
  if ((m[1] === 'topic' && !topic) || !names.every((n) => HERDR_NAME.test(n))) return { names: [], summary: oneLine(m[2]), body };
  return { names, summary: colon < 0 ? '' : oneLine(m[2].slice(colon + 1)), body, ...(topic ? { topic: topic[1] } : {}) };
}

// whether a post shows anything in a Desk's chat: its words, or its tag's heading (a summary, or several workers: chat/ChatLog.tsx's ThreadHead)
const shows = (post: string): boolean => { const t = splitThread(post); return !!t.body.trim() || !!t.summary || t.names.length > 1; };

// the bridge's line that names a worker without WORKER_NOTICE's form: a to-do item of its ticked off by the user
// (`… (<name>, <url>)`)
const TICKED_OFF = /^\[yoicks\] to-do (?:done|dismissed) by the user: .*\(([a-z][a-z0-9_-]{0,31})(?:, [^()]*)?\)$/s;
const TODO_WORKER = / \(id \S+, worker ([a-z][a-z0-9_-]{0,31})(?:, \S+)?\)$/; // its last group, todoQuote's

// the Desk's own calls as notices (agent_start, agent_prompt): part of its turn, never one
const CALL_NOTICE = /^\[yoicks\] (?:started |(?:not )?sent to |removed )/;
// a user item that begins a turn: the user's message, a wake-up (not a notice of the Desk's calls, a line made from a
// tool's result, an interrupt's or a compaction's line, which come within a turn)
const isTurn = (it: TimelineItem): it is Extract<TimelineItem, { kind: 'user' }> =>
  it.kind === 'user' && !fromTool.has(it) && !isInterrupt(it) && !CALL_NOTICE.test(it.text) && !COMPACTION.test(it.text);
// the quote lines an item can be replied to with, as the chat's Reply makes them (chat/ChatLog.tsx's Repliable); each item's once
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
  /** its quote line (chat/ChatLog.tsx's data-quote): where the chat shows it */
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

// A reply (a Desk's Reply on a message, or Ask on a to-do item or an agent): the message sent starts with one quote line,
// a Markdown blockquote the orchestrator reads as it is, then a blank line and the user's words. The line
// names what it quotes (`of`), and the chat finds a message's original by it (chat/ChatLog.tsx's data-quote). Add to to-do on
// an orchestrator's message sends its line alone (`add`): rules.md has the orchestrator put what it asks of the user on
// the to-do list.
export type QuoteOf = 'you' | 'me' | 'notice' | 'todo' | 'agent' | 'add';
const QUOTE_HEAD: Record<QuoteOf, string> = {
  you: 'Replying to your message', // the orchestrator's
  me: 'Replying to my message', // the user's
  notice: 'Replying to this notice', // the bridge's [yoicks] line
  todo: 'To-do',
  agent: 'Agent',
  add: 'Add to to-do', // an orchestrator's message, to the to-do list
};
const QUOTE_OF = new Map(Object.entries(QUOTE_HEAD).map(([of, head]) => [head, of as QuoteOf]));
const QUOTE_RE = /^> (Replying to your message|Replying to my message|Replying to this notice|To-do|Agent|Add to to-do): (.+)(?:\n\n|\n?$)/;
const EXCERPT = 100; // characters of the quoted message, on one line
/** `s` on one line: each run of white space, line breaks included, a space */
export const oneLine = (s: string): string => s.replace(/\s+/g, ' ').trim();

// a message's text as the chat shows it: renderMarkdown's HTML (escaped text and its own tags only) without its
// tags, an inline one's (bold, code, a link…) gone, any other's a space, and its four entities back as characters
const plain = (s: string): string => renderMarkdown(s)
  .replace(/<\/?(?:strong|em|del|code|a)\b[^>]*>/g, '')
  .replace(/<[^>]*>/g, ' ')
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');

/** The quote line of a message: its text on one line, as it reads (a notice's: as it is, the chat shows it so), cut short. */
export function quoteLine(of: Exclude<QuoteOf, 'todo' | 'agent'>, text: string): string {
  const cs = [...((of === 'notice' ? '' : oneLine(plain(text))) || oneLine(text))]; // nothing shown (an empty code block): its text
  return `> ${QUOTE_HEAD[of]}: ${cs.length > EXCERPT ? `${cs.slice(0, EXCERPT).join('').trimEnd()}…` : cs.join('')}`;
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

export interface Quote {
  of: QuoteOf;
  /** the line as sent (an original's data-quote is the same line) */
  line: string;
  /** what it shows of the original: its excerpt (a to-do item's text, without its id; an agent's name and purpose) */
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

// The topic a Desk's message is about (sent while its chat was filtered to one: the composer's chip): one line after its
// quote line (if any), before its repository's, which rules.md has the orchestrator answer under and topicItems files by.
const TOPIC_RE = /^> Topic: ([a-z][a-z0-9_-]{0,47})(?: — .*)?(?:\n\n|\n?$)/;

/** A topic a message can name: a slug, as a tag writes it (a worker's own topic is its name, which may be a tab's title). */
export const isTopicSlug = (s: string): boolean => /^[a-z][a-z0-9_-]{0,47}$/.test(s);

/** The line that names topic `slug`, with its latest summary. */
export const topicLine = (slug: string, summary: string): string => `> Topic: ${slug}${summary ? ` — ${oneLine(summary)}` : ''}`;

/** The topic `text` (a message's words, after its quote) names first, and the words after it; or null. */
export function parseTopic(text: string): { slug: string; body: string } | null {
  const m = TOPIC_RE.exec(text);
  return m ? { slug: m[1], body: text.slice(m[0].length) } : null;
}

// An older app's reply in a worker's thread that its Desk's chat showed too: one line after its agent quote, never shown
const ALSO_RE = /^> Also in the Desk chat(?:\n\n|\n?$)/;

/** The quote a message starts with, or null. */
export function parseQuote(text: string): Quote | null {
  const m = QUOTE_RE.exec(text);
  if (!m) return null;
  const of = QUOTE_OF.get(m[1])!;
  const excerpt = of === 'todo' ? m[2].replace(/ \(id [^)]*\)$/, '') : of === 'agent' ? m[2].replace(/ \(pane [^)]*\)$/, '') : m[2];
  const body = text.slice(m[0].length);
  return { of, line: `> ${m[1]}: ${m[2]}`, excerpt, body: of === 'agent' ? body.replace(ALSO_RE, '') : body };
}

/** The worker a message's quote names (an agent's, a to-do item's that has one), if any: the topic it goes to (topicItems). */
export function quotedWorker(q: Quote | null): string | undefined {
  return q?.of === 'agent' ? q.excerpt.split(' — ')[0] : q?.of === 'todo' ? TODO_WORKER.exec(q.line)?.[1] : undefined;
}

/** The data-quote of the message `q` quotes (chat/ChatLog.tsx): its line, but an Add to to-do's is its orchestrator's message's Reply line. */
export const originalLine = (q: Quote): string => (q.of === 'add' ? `> ${QUOTE_HEAD.you}: ${q.excerpt}` : q.line);
