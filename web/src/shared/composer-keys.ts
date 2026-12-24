/**
 * A composer's keys. Enter: on a PC it sends (Shift+Enter inserts a newline), on a touch
 * device it inserts a newline and only the Send button sends, so a phone keyboard's
 * return key can't fire off a half-typed message. A terminal's editing keys (Ctrl+W, U, K, A, E, H), on a PC whose
 * Settings turned them on (off by default, each device its own, STORAGE_TERMINAL_KEYS).
 */

/**
 * A PC: the primary pointer is a mouse or trackpad (fine, can hover). The device, not the UA string: phones and
 * tablets answer `hover: none` / `pointer: coarse` whatever browser they run (a UA string can be desktop-mode
 * spoofed), while a touchscreen laptop answers for its trackpad. The primary pointer, not `any-pointer`: that would
 * turn a phone with a stylus or a mouse paired once into a PC. Read on each keydown, so it follows changes.
 */
export const DESKTOP_QUERY = '(hover: hover) and (pointer: fine)';

export const STORAGE_TERMINAL_KEYS = 'herdr_terminal_keys'; // 'true': the terminal's editing keys (Settings); off by default

export const terminalKeysOn = (): boolean => localStorage.getItem(STORAGE_TERMINAL_KEYS) === 'true';
export const setTerminalKeys = (on: boolean): void => localStorage.setItem(STORAGE_TERMINAL_KEYS, String(on));

type Key = Pick<KeyboardEvent, 'key' | 'shiftKey' | 'ctrlKey' | 'altKey' | 'metaKey' | 'isComposing' | 'keyCode'>;

// a key an IME takes: isComposing marks it, and Safari fires the one that confirms a conversion after compositionend
// (isComposing false) with keyCode 229
const composing = (e: Key): boolean => e.isComposing || e.keyCode === 229;

/** Whether this keydown is `key` alone: no modifier, and none an IME takes. */
export const plainKey = (e: Key, key: string): boolean =>
  !composing(e) && e.key === key && !e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey;

/** Whether this keydown sends the message instead of inserting a newline: never the Enter that confirms an IME conversion. */
export const enterSends = (e: Key, desktop: boolean): boolean => desktop && plainKey(e, 'Enter');

/** What a terminal's editing key does to `text`, its selection `start`–`end`: the range it selects, deleted when `del` (a
 *  move selects nothing, the caret at `from`); null for any other key. A line is the text between line breaks (not as
 *  wrapped); a selection goes as Backspace takes it. */
export function terminalEdit(
  e: Key,
  text: string,
  start: number,
  end: number,
): { from: number; to: number; del: boolean } | null {
  if (composing(e) || !e.ctrlKey || e.shiftKey || e.altKey || e.metaKey) return null;
  const k = e.key.toLowerCase(); // Caps Lock gives 'W'
  const lineStart = start ? text.lastIndexOf('\n', start - 1) + 1 : 0;
  const lineEnd = text.includes('\n', end) ? text.indexOf('\n', end) : text.length;
  if (k === 'a') return { from: lineStart, to: lineStart, del: false };
  if (k === 'e') return { from: lineEnd, to: lineEnd, del: false };
  if (!['w', 'u', 'k', 'h'].includes(k)) return null;
  if (start !== end) return { from: start, to: end, del: true };
  const before = text.slice(0, start);
  if (k === 'k') return { from: start, to: lineEnd > start ? lineEnd : Math.min(start + 1, text.length), del: true }; // at a line's end, its break
  const from =
    k === 'u'
      ? lineStart < start
        ? lineStart
        : Math.max(start - 1, 0)
      : k === 'h'
        ? ([...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(before)].at(-1)?.index ?? 0)
        : wordStart(before);
  return { from, to: start, del: true };
}
/** Where Ctrl+W deletes back to from the end of `before`: the spaces and punctuation there, then the word (an emoji, a
 *  symbol) before them, by Intl.Segmenter's words, as Ctrl+Backspace's (Japanese has its words without spaces between
 *  them; unlike Ctrl+Backspace, a punctuation mark goes with the word before it, as Emacs's), never past a line break; at
 *  a line's start, the break. */
function wordStart(before: string): number {
  const segs = [...new Intl.Segmenter(undefined, { granularity: 'word' }).segment(before)];
  let i = segs.length - 1;
  if (segs[i]?.segment === '\n') return segs[i].index;
  while (i >= 0 && segs[i].segment !== '\n' && /^[\s\p{P}]+$/u.test(segs[i].segment)) i--;
  if (i < 0) return 0;
  return segs[i].segment === '\n' ? segs[i].index + 1 : segs[i].index;
}

/** A terminal's editing key in `t`: true when it was one (the caller prevents the browser's own: Ctrl+U's page source,
 *  Ctrl+K's search…, Ctrl+A's select all). It deletes through the browser's own delete where it has one, so Undo (Ctrl+Z)
 *  takes it back. */
export function terminalKey(t: HTMLTextAreaElement, e: Key): boolean {
  const edit = terminalEdit(e, t.value, t.selectionStart, t.selectionEnd);
  if (!edit) return false;
  t.setSelectionRange(edit.from, edit.to);
  if (edit.del && edit.from < edit.to && !document.execCommand?.('delete')) {
    t.setRangeText('', edit.from, edit.to, 'end');
    t.dispatchEvent(new Event('input', { bubbles: true }));
  }
  // a textarea scrolls to its caret as it is focused, not as its selection is set: else Ctrl+A on a line taller than the
  // field would leave the caret out of view
  t.blur();
  t.focus();
  return true;
}
