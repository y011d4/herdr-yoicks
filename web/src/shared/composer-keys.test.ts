import assert from 'node:assert/strict';
import { describe, it } from 'vitest';
import { enterSends, terminalEdit } from './composer-keys.ts';

const key = (k: string, mods: Partial<KeyboardEvent> = {}) => ({
  key: k,
  shiftKey: false,
  ctrlKey: false,
  altKey: false,
  metaKey: false,
  isComposing: false,
  keyCode: k === 'Enter' ? 13 : 65,
  ...mods,
});

describe('enterSends', () => {
  it.each([
    ['sends on Enter on a PC', key('Enter'), true, true],
    ['ignores other keys', key('a'), true, false],
    ['never sends on a touch device', key('Enter'), false, false],
  ])('%s', (_, e, pc, want) => assert.equal(enterSends(e, pc), want));

  it.each(['shiftKey', 'ctrlKey', 'altKey', 'metaKey'] as const)('leaves Enter with %s to insert a newline', (m) => {
    assert.equal(enterSends(key('Enter', { [m]: true }), true), false);
  });

  it.each([
    ['isComposing', { isComposing: true }],
    // Safari fires it after compositionend, so isComposing is false
    ['keyCode 229', { keyCode: 229 }],
  ])('never sends the Enter that confirms an IME conversion (%s)', (_, mods) =>
    assert.equal(enterSends(key('Enter', mods), true), false),
  );
});

describe('terminalEdit', () => {
  const ctrl = (k: string, mods: Partial<KeyboardEvent> = {}) => key(k, { ctrlKey: true, ...mods });
  /** what Ctrl+k does to `before|after` (the caret at |): the text after it and the caret, or null */
  const edit = (k: string, at: string, mods: Partial<KeyboardEvent> = {}): string | null => {
    const caret = at.indexOf('|');
    const text = at.replace('|', '');
    const r = terminalEdit(ctrl(k, mods), text, caret, caret);
    if (!r) return null;
    const out = r.del ? text.slice(0, r.from) + text.slice(r.to) : text;
    return `${out.slice(0, r.from)}|${out.slice(r.from)}`;
  };

  it.each([
    ['W: the word before the caret', 'w', 'foo bar|', 'foo |'],
    ['W: the spaces, then the word before them', 'w', 'foo bar  |', 'foo |'],
    ['W: punctuation, then the word', 'w', 'a.b, c|', 'a.b, |'],
    ['W: the start of a word the caret is in', 'w', 'hello|world', '|world'],
    ['W: Japanese by its words, not to the last space', 'w', '今日は良い天気です|', '今日は良い天気|'],
    ['W: the 。 and the word before it', 'w', '日本語のtextです。|', '日本語のtext|'],
    ['W: an emoji alone, not the word before it', 'w', 'hello 👍|', 'hello |'],
    ['W: a symbol alone', 'w', 'a → |', 'a |'],
    ['W: not past the line break', 'w', 'x\n  |', 'x\n|'],
    ['W: at a line start, the line break', 'w', 'x\n|y', 'x|y'],
    ['W: at the start, nothing', 'w', '|x', '|x'],
    ['U: back to the line start', 'u', 'one\ntwo th|ree', 'one\n|ree'],
    ['U: at a line start, the line break', 'u', 'one\n|two', 'one|two'],
    ['U: on the first line', 'u', 'ab|c', '|c'],
    ['U: at the start, nothing', 'u', '|\nx', '|\nx'],
    ['K: to the line end', 'k', 'o|ne\ntwo', 'o|\ntwo'],
    ['K: at a line end, the line break', 'k', 'one|\ntwo', 'one|two'],
    ['K: at the end, nothing', 'k', 'one|', 'one|'],
    ['H: the character before the caret', 'h', 'ab|c', 'a|c'],
    ['H: a whole emoji', 'h', 'a👍🏽|', 'a|'],
    ['H: at the start, nothing', 'h', '|a', '|a'],
    ['A: to the line start', 'a', 'one\ntw|o', 'one\n|two'],
    ['A: on the first line', 'a', 'on|e', '|one'],
    ['E: to the line end', 'e', 'o|ne\ntwo', 'one|\ntwo'],
    ['E: on the last line', 'e', 'one\nt|wo', 'one\ntwo|'],
    ['a capital letter (Caps Lock) all the same', 'W', 'foo bar|', 'foo |'],
  ])('Ctrl+%s', (_, k, at, want) => assert.equal(edit(k, at), want));

  it('a selection: each delete takes it alone, as Backspace does; A and E move from its start or end', () => {
    for (const k of 'wukh') assert.deepEqual(terminalEdit(ctrl(k), 'one two\nx', 2, 5), { from: 2, to: 5, del: true });
    assert.deepEqual(terminalEdit(ctrl('a'), 'one\ntwo three', 5, 9), { from: 4, to: 4, del: false });
    assert.deepEqual(terminalEdit(ctrl('e'), 'one two\nx', 1, 3), { from: 7, to: 7, del: false });
  });

  it.each([
    ['another letter', ctrl('c')],
    ['Ctrl+Backspace (the browser deletes the word itself)', ctrl('Backspace')],
    ['the letter without Ctrl', key('w')],
    ['Ctrl+Shift', ctrl('w', { shiftKey: true })],
    ['Ctrl+Alt (AltGr)', ctrl('w', { altKey: true })],
    ['Ctrl+Meta', ctrl('w', { metaKey: true })],
    ['an IME composition (isComposing)', ctrl('w', { isComposing: true })],
    ['an IME composition (keyCode 229)', ctrl('u', { keyCode: 229 })],
  ])('leaves %s to the browser', (_, e) => assert.equal(terminalEdit(e, 'foo bar', 7, 7), null));
});
