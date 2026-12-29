/** transcript/posts.ts — an orchestrator's message as its posts (splitPosts), its suggestions (splitSuggestions) and a
 *  post's topic or thread tag (splitThread). */
import { fenceRuns, HR_RE, LIST_RE, oneLine, startsTable } from './markdown.ts';

// a line of `---` alone (three or more) with a blank line (or the message's end) on both sides: where an orchestrator's
// message ends one post and begins the next (orchestrator/rules.md tells it so, and it is what a model writes between
// topics anyway). Markdown's rule there, so where nothing cuts (a pane's chat, an older build) it reads as one. With
// text right over it, it is a heading's underline (or front matter's end), and stays; `***` and `___` stay rules too.
const POST_BREAK = /^ {0,3}-{3,}[ \t]*$/;
const blank = (line = ''): boolean => /^\s*(?:-->\s*)?$/.test(line); // or the end of the suggestions' block over it (hidden)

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

// What the orchestrator suggests the user answer a post with (rules.md): a hidden block at the post's very end,
// `<!-- suggest`, then one suggestion a line (a list's `- ` is let pass), then `-->`. A Desk's chat never shows it; it
// offers them under the post (openReplies). At most 3, each one line of at most SUGGESTION_MAX characters. Forgiving where
// a post has more than one: each ends at its own first `-->`, every one is hidden, and the last one's are offered (a union
// cut at 3 could halve the pick it ends on).
// One inside a code block is the code's (fenceRuns). The spaces before it are taken from their first ((?<![ \t])):
// tried from each of a long run, each read to its end, it took seconds.
const SUGGEST_RE = /(?<![ \t])[ \t]*<!--[ \t]*suggest[ \t]*\n([\s\S]*?)-->[ \t]*/g;
const NOT_A_SUGGESTION = /^(?:<!--|[-*_=<>!\s]*$)/; // a blank line, a rule (`---`), an arrow, a comment's opening
const SUGGESTION_MAX = 60;

/** A post's text without its suggestions' blocks, and the last block's suggestions ([]: none). */
export function splitSuggestions(text: string): { text: string; suggestions: string[] } {
  let last: RegExpExecArray | undefined;
  const rest = fenceRuns(text)
    .map(({ open, lines }) => {
      const run = lines.join('\n');
      if (open) return run;
      // up to its last `-->` (and the spaces after it): no block ends past it, so none is looked for there (each opening
      // past it, read to the end, took seconds over a long run of them)
      const head = /^[\s\S]*-->[ \t]*/.exec(run)?.[0] ?? '';
      last = [...head.matchAll(SUGGEST_RE)].at(-1) ?? last;
      return head.replace(SUGGEST_RE, '') + run.slice(head.length);
    })
    .join('\n');
  if (!last) return { text, suggestions: [] };
  const lines = last[1]
    .split('\n')
    .map((l) => l.replace(/^\s*[-*]\s+/, '').trim())
    .filter((l) => !NOT_A_SUGGESTION.test(l) && [...l].length <= SUGGESTION_MAX);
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
// topics: topicItems). Right under a topic tag, `<!-- parent <slug> -->` names the topic it branched from; one that doesn't
// read, or anywhere else, is a comment line as any other.
const THREAD_RE = /^[ \t]*<!--[ \t]*(thread|topic)\b((?:(?!-->).)*)-->[ \t\r]*$/; // up to its first `-->`, nothing after it
const TOPIC_HEAD = /^([a-z][a-z0-9_-]{0,47})(?:[ \t]*\(([^)]*)\))?$/; // `<slug>` or `<slug> (<name>, …)`
const PARENT_RE = /^[ \t]*<!--[ \t]*parent[ \t]+([a-z][a-z0-9_-]{0,47})[ \t]*-->[ \t\r]*$/;
const HERDR_NAME = /^[a-z][a-z0-9_-]{0,31}$/;
// a line that is an HTML comment alone, outside a code block: markdown's, never shown (a tag further down, a stray
// `<!-- suggest … -->`); one a line shares with text, or over several lines, stays as written (fail open). A blank line
// takes its place, so the block it ends (a paragraph, a quote) still ends there, as in CommonMark; one indented under a
// list item is the item's, whose list goes on past it: no line
const COMMENT_LINE = /^[ \t]*<!--(?:(?!-->).)*-->[ \t\r]*$/;
const uncommented = (text: string): string =>
  fenceRuns(text)
    .flatMap(({ open, lines }) => {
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
    })
    .join('\n');

interface ThreadTag {
  /** the workers it is about ([]: none, or its tag didn't read) */
  names: string[];
  /** its one line for the chat ('': none) */
  summary: string;
  /** the post without its tag line and its other comment lines (COMMENT_LINE) */
  body: string;
  /** a topic tag's slug (a thread tag has none) */
  topic?: string;
  /** the topic its parent line names, as written (its own slug: it branched from none) */
  parent?: string;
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
  if ((m[1] === 'topic' && !topic) || !names.every((n) => HERDR_NAME.test(n)))
    return { names: [], summary: oneLine(m[2]), body };
  const parent = topic && nl >= 0 ? PARENT_RE.exec(post.slice(nl + 1).split('\n', 1)[0])?.[1] : undefined;
  return {
    names,
    summary: colon < 0 ? '' : oneLine(m[2].slice(colon + 1)),
    body,
    ...(topic ? { topic: topic[1] } : {}),
    ...(parent ? { parent } : {}),
  };
}

// whether a post shows anything in a Desk's chat: its words, or its tag's heading (a summary, or several workers: chat/Workers.tsx's ThreadHead)
export const shows = (post: string): boolean => {
  const t = splitThread(post);
  return !!t.body.trim() || !!t.summary || t.names.length > 1;
};

// A Desk's post past FOLD_OVER lines (its non-blank lines as written) folds after its first FOLD_SHOW (chat/ChatItem.tsx:
// under them a line more fading out, the rest behind Show more), the cut taken back to a line that starts a block
// (BLOCK_START, a table or one after a blank line), so it falls between blocks, not in a code block or a list item. None in
// its first lines (a long code block from the first, a paragraph of short lines): its third line all the same. Past the
// line fading out a fold hides three lines at the least: a post only a line or two longer than the fold shows whole.
// ponytail: a long paragraph is one line, however many it wraps to; count by its length if such posts go unfolded.
export const FOLD_SHOW = 3;
export const FOLD_OVER = FOLD_SHOW + 1 + 2;
const BLOCK_START = /^(?:(?:[-*+]|\d+[.)]|#{1,6})\s|```|~~~)/; // at the margin: a list item, a heading, a code block's fence

/** A post's (its body's) first lines when it folds, and how many lines the rest has; null: it shows whole. */
export function foldPost(body: string): { head: string; hidden: number } | null {
  const lines: string[] = [];
  const code: boolean[] = []; // a code block's line, past its opening fence
  for (const { open, lines: run } of fenceRuns(body))
    for (const [i, l] of run.entries()) {
      lines.push(l);
      code.push(!!open && i > 0);
    }
  const shown = lines.flatMap((l, i) => (l.trim() ? [i] : [])); // the non-blank lines
  if (shown.length <= FOLD_OVER) return null;
  const starts = (i: number): boolean =>
    !code[i] && /^\S/.test(lines[i]) && (!lines[i - 1].trim() || BLOCK_START.test(lines[i]) || startsTable(lines, i));
  let k = FOLD_SHOW; // the first folded line, of `shown`
  while (k > 1 && !starts(shown[k])) k--;
  if (!starts(shown[k])) k = FOLD_SHOW;
  return { head: lines.slice(0, shown[k]).join('\n').trimEnd(), hidden: shown.length - k };
}
