/**
 * prompt.ts — pure parsing/identity for a live TUI prompt on a pane's screen.
 *
 * stripAnsi, parsePrompt and promptIdentity are mirrored in the Go bridge (internal/question/prompt.go,
 * which recomputes the identity to verify an answer: diverging, an answer would 409 or a stale
 * menu verify); testdata/vectors/prompt.json, run by both sides' tests, keeps the two in sync.
 * Only this copy joins a wrapped label and reads the descriptions.
 */

// description: the text Claude Code prints under an option, indented ('' if none).
export interface PromptOption {
  send: string;
  label: string;
  description: string;
}
export interface ParsedPrompt {
  question: string | null;
  options: PromptOption[];
  selected: number;
}

// Terminal display width of a line: CJK and other wide glyphs occupy two cells.
const WIDE_CHAR = /[ᄀ-ᅟ⺀-꓏가-힣豈-﫿︰-﹏＀-｠￠-￦]/;
export function displayCols(line: string): number {
  let w = 0;
  for (const ch of line) w += WIDE_CHAR.test(ch) ? 2 : 1;
  return w;
}

// Whether `next` is the terminal's wrap of `prev` on a screen `width` cells wide: `prev`
// left no room for next's first word. The room is capped so a long first word (a path,
// a run of CJK text) under a short line still reads as a line of its own.
// ponytail: positions only, so a label ending within a word of the right edge takes its
// description as its own tail (rare: labels are short); Claude Code dims descriptions,
// so the ANSI style of the two lines would tell them apart if that ever matters.
function isWrap(prev: string, next: string, width: number): boolean {
  const room = width - displayCols(prev);
  return room <= 12 && room <= displayCols(next.match(/\S+/)?.[0] ?? '');
}

// Rejoin line `next` to `text`, which ends with line `prev`. A word wrap dropped a
// space there. A word too long for a whole line (a path) was split mid-word, and CJK
// text breaks between any two glyphs; those dropped none, and filled `prev` (up to one
// cell short when the next glyph is wide and didn't fit).
// ponytail: two separate words that each fill most of a line, the first ending right
// at the edge, look the same as one split word (Claude Code marks neither) and get
// joined; a long path split mid-word is the common case, so it wins.
function joinWrap(text: string, prev: string, next: string, width: number): string {
  const t = next.trim();
  const tail = prev.match(/\S+$/)?.[0] ?? '';
  const head = t.match(/^\S+/)?.[0] ?? '';
  const room = width - displayCols(prev);
  const full = room === 0 || (room === 1 && WIDE_CHAR.test(head[0] ?? ''));
  const split =
    full &&
    (displayCols(tail + head) > width - next.search(/\S/) ||
      (WIDE_CHAR.test(tail.slice(-1)) && WIDE_CHAR.test(head[0] ?? '')));
  return split ? text + t : `${text} ${t}`;
}

// A menu's navigation hint line. Deliberately menu-specific ("Enter to select /
// confirm", the ↑/↓ arrows, "Esc to cancel / close") — NOT generic phrases like
// "Tab to" or "Space to", which appear in the composer/status bar (e.g. "shift+tab
// to cycle") and would otherwise sweep the volatile status bar into the identity or
// mislabel it as a prompt hint.
const MENU_HINT = /(Enter to (select|confirm)|↑\/↓|↑ ↓|Esc to (cancel|close))/i;

// What Claude Code 2.1.332 draws in a dialog while an unattended session waits on it, a new
// text each second: "⚠ Claude Code will automatically block this request in 1:54, to avoid
// holding up an unattended session" ("in about 2 minutes" with reduced motion), wrapped at
// another space on a narrow pane as the time gets shorter. promptIdentity leaves it out.
const COUNTDOWN = /⚠\s+Claude\s+Code\s+will\s+automatically\s+block[^,⚠]*,[^,⚠]*?session/g;

// ESC/BEL as \x1b/\x07 escapes, never raw control bytes.
export function stripAnsi(s: string): string {
  return s.replace(/\x1b\[[0-9;:?]*[a-zA-Z]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)?/g, '');
}

// Parse a numbered selection menu ("❯ 1. Yes\n  2. No …") out of a live TUI prompt
// (permission / plan / confirm / AskUserQuestion dialogs), which carry no structured
// transcript data: the question text, the options (bottom-most sequential 1,2,3…
// block), and which option is highlighted (the ❯ marker, 1-based). The lines right
// under an option that are indented at least to its text (past a multi-select's "[ ]"
// box, so that menu's unnumbered "Submit" row is not one) continue it: first the rest
// of a label the terminal wrapped, then its description (Claude Code prints those
// below the label, however many lines they wrap to). Other non-option lines —
// dividers, blanks — sit between options too, so they're skipped without ending the
// block; a long run of them (gap > 4) ends it and a fresh "1." restarts it. Requires
// >= 2 options AND a ❯ highlight: an active menu always highlights an option, while
// ordinary numbered prose ("1. do X … 2. do Y") does not, so the marker is what tells a
// real, answerable menu from plain output. (Verified against a real captured
// AskUserQuestion screen.)
export function parsePrompt(text: string): ParsedPrompt | null {
  return menu(text)?.prompt ?? null;
}

// parsePrompt's work, and `top`: the line its box begins on (its top rule or title line), 0 when it has none.
function menu(text: string): { prompt: ParsedPrompt; top: number } | null {
  const raw = text.split('\n'); // kept un-stripped so the menu box border (│) is visible
  const lines = raw.map((l) => l.replace(/[│┃╭╮╰╯─━┌┐└┘├┤┬┴┼]/g, ' ').replace(/\s+$/, ''));
  const width = Math.max(...raw.map((l) => displayCols(l.replace(/\s+$/, '')))); // the full-width ─ rule
  const blocks: Array<{ options: PromptOption[]; selected: number; first: number; last: number }> = [];
  let cur: PromptOption[] = [];
  let sel = 0;
  let first = -1;
  let last = -1;
  let gap = 0;
  let col = 0; // the column of the current option's text
  let cont = false; // still on lines continuing the current option
  let inLabel = false; // ...and on the label's wrapped part, not yet its description
  const commit = (): void => {
    if (cur.length >= 2) blocks.push({ options: cur, selected: sel, first, last });
    cur = [];
    sel = 0;
    first = -1;
    last = -1;
    gap = 0;
  };
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i].trim();
    // A line indented to the current option's text continues it, even one that reads
    // like an option ("2. …" in a description), and is no gap.
    if (cur.length && cont && t && lines[i].search(/\S/) >= col) {
      const o = cur[cur.length - 1];
      const prev = lines[i - 1];
      if (inLabel && isWrap(prev, lines[i], width)) o.label = joinWrap(o.label, prev, lines[i], width);
      else {
        inLabel = false;
        o.description = o.description ? joinWrap(o.description, prev, lines[i], width) : t;
      }
      continue;
    }
    const m = lines[i].match(/^\s*([❯➤▶►])?\s*(\d+)[.)]\s+(\S.*)$/);
    if (!m) {
      if (cur.length) {
        cont = false;
        if (++gap > 4) commit();
      }
      continue;
    }
    gap = 0;
    col = lines[i].length - m[3].length + (/^\[.\] /u.test(m[3]) ? 4 : 0);
    cont = inLabel = true;
    const num = Number(m[2]);
    if (num === cur.length + 1) {
      if (first < 0) first = i;
      last = i;
      if (m[1]) sel = num;
      cur.push({ send: m[2], label: m[3].trim(), description: '' });
    } else {
      commit();
      if (num === 1) {
        cur = [{ send: '1', label: m[3].trim(), description: '' }];
        first = i;
        last = i;
        if (m[1]) sel = 1;
      }
    }
  }
  commit();
  const best = blocks.length ? blocks[blocks.length - 1] : null; // bottom-most block
  if (!best) return null;
  // No ❯, no menu. A navigation hint never promotes a block: a hint below the numbers
  // could belong to a *different* prompt beneath unrelated prose, which must not become
  // tappable buttons. Unhighlighted numbers are answered on the raw terminal (always shown).
  if (best.selected === 0) return null;
  // Reject the block when a DIFFERENT prompt sits below it: it is then stale scrollback,
  // and a digit would land on the lower prompt. A blocked pane's menu is the bottom of its
  // screen (no composer or status bar under it), so walking down from the last option
  // meets only blanks and indented descriptions ("     ✓ recommended") before its own
  // hint. Anything else is foreign: a new box's ─/━ top rule (keyed on the rule, not a
  // ☐/☑ category line, which reads like an indented "✓"/"☐" description) or left-aligned
  // content, whether or not that lower prompt has a hint of its own (EOF). Hints ABOVE
  // are ignored.
  let sawForeign = false;
  for (let i = best.last + 1; i < lines.length; i++) {
    const t = lines[i];
    if (MENU_HINT.test(t)) break; // the menu's own hint (nothing foreign preceded it) — end of the menu
    if (/[─━]{4,}/.test(raw[i] ?? '')) {
      sawForeign = true;
      continue;
    } // a new box's top rule below = a different prompt
    if (!t.trim()) continue; // blank — continuation
    if (/^\s+\S/.test(t)) continue; // indented option description — continuation (e.g. "     ✓ recommended")
    sawForeign = true; // left-aligned content below the options → a different prompt
  }
  if (sawForeign) return null; // a different prompt sits below this block → it is stale, hint or not
  // Question: the lines just above the first option, walking up past the box's padding
  // blanks (one sits between the question and the options, so "stop at the first blank"
  // would lose it) to its top edge: a ─/━ rule or the ☐/☑ category line. Taken only if
  // that edge was reached: output above a bare menu has none, and is no question.
  // The rule is a line of its own (one in a command or a diff has text beside it), and
  // however far up: a permission's box holds the whole command, wrapped over as many
  // lines as it takes. A title line is one as drawn (a box's content line starts with its
  // │ or a diff's line number), and an edge only within 12 lines (a ✓ further up is
  // output, not a box).
  const isRule = (i: number): boolean => /^\s*[╭┌]?[─━]{4,}[╮┐]?\s*$/.test(raw[i] ?? '');
  const qLines: string[] = []; // bottom up
  let boxed = false;
  let top = 0;
  for (let i = best.first - 1; i >= 0; i--) {
    const t = lines[i].trim();
    if (isRule(i)) {
      boxed = true;
      top = i;
      break;
    } // box top rule — edge reached
    if (i >= best.first - 12 && /^\s*[←☐☑✓]/.test(raw[i] ?? '')) {
      boxed = true;
      top = i;
      break;
    } // category/title line, or the tab bar of several questions — edge reached
    if (!t) continue; // padding blank — keep looking for the box edge
    if (/^(Enter to select|Press|Type something|Chat about this|↑|↓|Esc|Tab)/i.test(t)) continue;
    qLines.push(t.replace(/^[•·]+\s*/, ''));
  }
  const question = boxed && qLines.length ? qLines.reverse().join(' ') : null;
  return { prompt: { question, options: best.options, selected: best.selected }, top };
}

// Where a tapped answer stands, from its pane's status (pane-view.ts's settlePendingAnswer):
// 'back' once the press is confirmed and the agent has gone `working` (the answer
// reached it and it moved on), 'stay' when it left the prompt without working (a
// permission No: it waits for the user's instructions), else 'wait' (still blocked:
// the next question of several, or not landed yet).
export function answerOutcome(
  sent: boolean,
  sawWorking: boolean,
  status: string | undefined,
): 'back' | 'stay' | 'wait' {
  if (!sent) return 'wait';
  if (sawWorking) return 'back';
  return status === 'blocked' ? 'wait' : 'stay';
}

// Identity of the on-screen prompt, used to skip needless re-renders and — when
// answering — to detect that the prompt changed out from under a stale button so a
// digit never lands on a different prompt. It is the visible prompt REGION, not the
// parsed question+options, so two prompts that parse alike (a null question with
// Yes/No) still differ. Its bottom edge is the LAST of its navigation hint or its last
// numbered option (a ❯-only menu has no hint): the status bar below ticks, and in the
// identity would 409 every tap. Its top edge is the menu's box (parsePrompt's top rule
// or title line), as the conversation above moves on its own while the dialog waits
// (Claude Code blinks the ● of a running tool: an MCP call's, a subagent's); a menu with
// no box has the screen's top. Box-drawing and ❯ markers are stripped so cursor
// movement and borders don't churn it, nor does the countdown to an auto-block (COUNTDOWN).
export function promptIdentity(text: string): string {
  text = text.replace(COUNTDOWN, '');
  const lines = text.split('\n').map((l) => l.replace(/[│┃╭╮╰╯─━┌┐└┘├┤┬┴┼❯➤▶►]/g, ' ').replace(/\s+$/, ''));
  const OPTION = /^\s*\d+[.)]\s+\S/;
  let end = lines.length;
  for (let i = 0; i < lines.length; i++) {
    if (MENU_HINT.test(lines[i]) || OPTION.test(lines[i])) end = i + 1;
  }
  return lines
    .slice(menu(text)?.top ?? 0, end)
    .join('\n')
    .replace(/\n{2,}/g, '\n')
    .trim();
}
