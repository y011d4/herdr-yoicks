/** transcript/markdown.ts — a chat message's markdown as escaped HTML (renderMarkdown, inlineMarkdown), its fenced code
 *  blocks' runs (fenceRuns), and its text on one line as the chat shows it (oneLine, plain). */

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// Only http(s) links and a worker's page (/page/<id>) become anchors; anything else (javascript:, data:, mailto:,
// other relative paths) is left as literal text so a transcript can't smuggle a
// script-URL into an href. `url` arrives already HTML-escaped.
function safeUrl(url: string): string | null {
  return /^(https?:\/\/|\/page\/\w+$)/i.test(url) ? url : null;
}

// A bare http(s) URL in escaped text: printable ASCII except `&` (only as `&amp;`) and `\`,
// so it ends at whitespace, `&lt;`/`&gt;`/`&quot;`, a stash placeholder, and at any
// non-ASCII character: Japanese around it (「詳細はhttps://a.b/cを見て。」) stays text.
// ponytail: a raw non-ASCII path (https://ja.wikipedia.org/wiki/東京) links only up to its
// first non-ASCII character; percent-encoded paths link whole.
const BARE_URL_RE = /https?:\/\/(?:&amp;|[\x21-\x25\x27-\x5b\x5d-\x7e])+/gi;

// GFM's autolink tail: trailing punctuation, a trailing `&`, and a `)`/`]` the URL
// doesn't open itself aren't part of it ("(see https://a.b/c).", "**https://a.b**"). Cut one by one from its end,
// the brackets counted once: a regex and a count per cut went over a long tail again for each.
function trimUrlTail(url: string): string {
  const n = (c: string): number => url.split(c).length - 1;
  const unopened: Record<string, number> = { ')': n(')') - n('('), ']': n(']') - n('[') };
  let end = url.length;
  for (;;) {
    const c = url[end - 1];
    if (url.endsWith('&amp;', end)) end -= 5;
    else if (".,:;!?*_~'".includes(c)) end--;
    else if (unopened[c] > 0) {
      unopened[c]--;
      end--;
    } else return url.slice(0, end);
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
  // a placeholder: its index between two NULs, a character stripped from the input, so no text can spell one
  const put = (html: string): string => `\u0000${stash.push(html) - 1}\u0000`;
  const link = (href: string, html: string): string =>
    put(`<a class="chat-link" href="${href}" target="_blank" rel="noopener noreferrer">${html}</a>`);
  const s = escapeHtml(raw.replace(/\u0000/g, ''))
    .replace(/(?<!`)(`+)(?!`)([^\n]+?)(?<!`)\1(?!`)/g, (_m, _run, c) => put(`<code>${c}</code>`)) // closed by a run as long (CommonMark)
    // [text](url). Where it doesn't read, as much is taken as no other `[` there could start one (up to the `]` its text
    // ends at, or after an unclosed `(url` its last `]`) and given back as it was, so none of it is read again: the
    // `[`s of a long run, each read to its end, took seconds
    .replace(/\[([^\]\n]+)(?:\]\(([^)\s]+)\)|\]\((?:[^)\s]*\])?)?/g, (m, text, url) => {
      const href = url && safeUrl(url);
      return href ? link(href, emphasis(text)) : m;
    })
    .replace(BARE_URL_RE, (m) => {
      const url = trimUrlTail(m);
      return /\/\/./.test(url) ? link(url, url) + m.slice(url.length) : m;
    });
  // Restore looped, not single-pass: a stashed link/code span can itself contain
  // a lower-indexed placeholder (e.g. `code` inside link text). Each pass resolves
  // one nesting level; every placeholder is put's, so indices only decrease and it terminates.
  let out = emphasis(s);
  while (/\u0000\d+\u0000/.test(out)) {
    out = out.replace(/\u0000(\d+)\u0000/g, (_m, i) => stash[Number(i)] ?? '');
  }
  return out;
}

/** Inline-only markdown that preserves line breaks (the thinking block), as HTML: escaped, as renderMarkdown's. */
export function inlineMarkdown(s: string): string {
  return renderInline(s).replace(/\n/g, '<br>');
}

// its marker's white space taken whole ((?!\s)): no other share of it with what follows is tried, over a long line
export const LIST_RE = /^(\s*)([-*+]|\d+[.)])\s+(?!\s)(.*)$/;
export const HR_RE = /^ {0,3}([-*_])[ \t]*(\1[ \t]*){2,}$/;

interface ListItem {
  indent: number;
  ordered: boolean;
  n: number; // an ordered one's number
  content: string;
}

// A line that ends the current paragraph because it opens a different block.
function isBlockStart(line: string): boolean {
  return /^ {0,3}#{1,6}\s/.test(line) || /^ {0,3}>/.test(line) || HR_RE.test(line) || LIST_RE.test(line);
}

// Build nested <ul>/<ol> from a flat, indent-tagged item list. Items deeper than
// the current level go inside the preceding <li>, left open until the next item at this level.
// An <ol> starts at its first item's number (CommonMark): a list that a blank line or a code block cuts is several
// here, each going on with the numbers as written.
function buildList(items: ListItem[], start: number, indent: number): { html: string; next: number } {
  const { ordered, n } = items[start];
  let html = ordered ? `<ol class="chat-ol"${n === 1 ? '' : ` start="${n}"`}>` : '<ul class="chat-ul">';
  let i = start;
  while (i < items.length && items[i].indent >= indent) {
    if (items[i].indent > indent) {
      const nested = buildList(items, i, items[i].indent);
      html += nested.html;
      i = nested.next;
      continue;
    }
    html += `${i > start ? '</li>' : ''}<li>${items[i].content}`;
    i++;
  }
  return { html: `${html}</li>${ordered ? '</ol>' : '</ul>'}`, next: i };
}

// a `\|` is its cell's, a `|`
function splitRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, '')
    .replace(/(?<!\\)\|$/, '')
    .split(/(?<!\\)\|/)
    .map((c) => c.trim().replace(/\\\|/g, '|'));
}

// the spaces at its end are its last cell's: never shared with a pattern after it, over a long line
const TABLE_SEP = /^ {0,3}\|?[ \t]*:?-+:?[ \t]*(\|[ \t]*:?-+:?[ \t]*)*(?:\|[ \t]*)?$/;

/** Whether a table starts at line `i`, a paragraph's or not, as GFM has it: a header row over a `---|:--:` separator of
 *  as many cells (`---` alone is a rule), neither of them another block's start. */
export function startsTable(lines: string[], i: number): boolean {
  const sep = lines[i + 1] ?? '';
  if (!TABLE_SEP.test(sep) || !/[|:]/.test(sep) || isBlockStart(sep) || isBlockStart(lines[i])) return false;
  return splitRow(lines[i]).length === splitRow(sep).length;
}

// The table that starts there: its header row, separator and body rows.
function renderTable(lines: string[], start: number): { html: string; next: number } {
  const header = splitRow(lines[start]);
  const align = splitRow(lines[start + 1]).map((c) => {
    const l = c.startsWith(':'),
      r = c.endsWith(':');
    return l && r
      ? ' style="text-align:center"'
      : r
        ? ' style="text-align:right"'
        : l
          ? ' style="text-align:left"'
          : '';
  });
  let i = start + 2;
  const rows: string[][] = [];
  while (i < lines.length && lines[i].includes('|') && lines[i].trim() !== '' && !isBlockStart(lines[i])) {
    rows.push(splitRow(lines[i]));
    i++;
  }
  const th = header.map((c, k) => `<th${align[k] ?? ''}>${renderInline(c)}</th>`).join('');
  const body = rows
    .map((r) => {
      const cells = r.slice(0, header.length).map((c, k) => `<td${align[k] ?? ''}>${renderInline(c)}</td>`);
      // the empty cells GFM fills a short row up with are one, as wide: it looks the same (a table has no line between
      // two cells), and one for each took a wide table of many short rows seconds
      const lacks = header.length - r.length;
      return `<tr>${cells.join('')}${lacks > 0 ? `<td colspan="${lacks}"></td>` : ''}</tr>`;
    })
    .join('');
  return {
    html: `<div class="chat-table-wrap"><table class="chat-table"><thead><tr>${th}</tr></thead><tbody>${body}</tbody></table></div>`,
    next: i,
  };
}

// A quote in this many is text, its `>`s shown: each is a call deeper, and a long run of `>` took all of the stack.
const QUOTE_DEPTH = 10;

// Parse a fence-free text region into block-level HTML: headings, lists,
// blockquotes (recursive, in `depth` of them), tables, horizontal rules, and paragraphs.
function renderBlocks(text: string, depth: number): string {
  const lines = text.split('\n');
  let html = '';
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (/^\s*$/.test(line)) {
      i++;
      continue;
    }

    // a heading's text: without the white space around it and a closing run of `#`s, and none with a line break (\r,
    // U+2028) in it. Cut by hand: a regex of its end tried each share of a long run of spaces, for seconds
    const h = /^ {0,3}(#{1,6})\s/.exec(line);
    if (h) {
      const t = line.slice(h[0].length).trim();
      let end = t.length;
      while (t[end - 1] === '#') end--;
      const title = t.slice(0, end).trimEnd();
      if (!/[\r\u2028\u2029]/.test(title)) {
        const lvl = h[1].length;
        html += `<h${lvl} class="chat-h chat-h${lvl}">${renderInline(title)}</h${lvl}>`;
        i++;
        continue;
      }
    }

    if (HR_RE.test(line)) {
      html += '<hr class="chat-hr">';
      i++;
      continue;
    }

    if (depth < QUOTE_DEPTH && /^ {0,3}>/.test(line)) {
      const quote: string[] = [];
      while (i < lines.length && /^ {0,3}>/.test(lines[i])) {
        quote.push(lines[i].replace(/^ {0,3}>[ \t]?/, ''));
        i++;
      }
      html += `<blockquote class="chat-quote">${renderMarkdown(quote.join('\n'), depth + 1)}</blockquote>`;
      continue;
    }

    if (startsTable(lines, i)) {
      const table = renderTable(lines, i);
      html += table.html;
      i = table.next;
      continue;
    }

    if (LIST_RE.test(line)) {
      const items: ListItem[] = [];
      while (i < lines.length) {
        const m = LIST_RE.exec(lines[i]);
        if (m) {
          items.push({
            indent: m[1].replace(/\t/g, '  ').length,
            ordered: /\d/.test(m[2]),
            n: Number.parseInt(m[2], 10),
            content: renderInline(m[3]),
          });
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
    while (i < lines.length && !/^\s*$/.test(lines[i]) && !isBlockStart(lines[i]) && !startsTable(lines, i)) {
      para.push(lines[i]);
      i++;
    }
    html += `<p class="chat-p">${renderInline(para.join('\n')).replace(/\n/g, '<br>')}</p>`;
  }
  return html;
}

// A fenced code block's opening line, as CommonMark's: three or more backticks or tildes (indented any amount, or after
// a list item's marker: in a list item), a backtick one's info string without a backtick. [1] what comes before it (its
// indent: the list item's), [2] the fence, whole ((?!`): its info string read once, not again for each shorter share
// of a long run), [3] the info string
const FENCE = /^([ \t]*(?:(?:[-*+]|\d+[.)])[ \t]+)?)(`{3,}(?!`)(?!.*`)|~{3,})(.*)$/s;
// only a line of the fence's own character, at least as many and nothing else, closes it, indented at most 3 more
const closes = (open: RegExpExecArray, line: string): boolean => {
  const t = line.trim();
  return t.length >= open[2].length && t === open[2][0].repeat(t.length) && line.search(/\S/) <= open[1].length + 3;
};

/** `text`'s lines in runs: each fenced code block's, its fences included (`open`: its opening line's FENCE match; one
 *  never closed runs to the end), and those between them (`open` null). What reads a message's markup reads only the
 *  latter (renderMarkdown, splitPosts, splitSuggestions); joined with '\n', the lines are `text` again. */
export function fenceRuns(text: string): { open: RegExpExecArray | null; lines: string[] }[] {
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
// text is escaped before formatting; only http(s) links become anchors). `depth`: the quotes it is in.
export function renderMarkdown(src: string, depth = 0): string {
  let html = '';
  let text = ''; // what comes before the next code block
  for (const { open, lines } of fenceRuns(src)) {
    if (!open) {
      text += lines.join('\n');
      continue;
    }
    // a list item's marker before it is its bullet, in that list (as before)
    html += renderBlocks(text + (open[1].trim() ? `\n${open[1]}` : ''), depth);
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
  return html + renderBlocks(text, depth);
}

/** `s` on one line: each run of white space, line breaks included, a space */
export const oneLine = (s: string): string => s.replace(/\s+/g, ' ').trim();

/** `s` cut to its first `n` characters, an … after them; as it is when it has no more */
export const cut = (s: string, n: number): string => {
  const cs = [...s];
  return cs.length > n ? `${cs.slice(0, n).join('').trimEnd()}…` : s;
};

// a message's text as the chat shows it: renderMarkdown's HTML (escaped text and its own tags only) without its
// tags, an inline one's (bold, code, a link…) gone, any other's a space, and its four entities back as characters
export const plain = (s: string): string =>
  renderMarkdown(s)
    .replace(/<\/?(?:strong|em|del|code|a)\b[^>]*>/g, '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&');
