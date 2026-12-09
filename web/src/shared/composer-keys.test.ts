import { describe, it } from 'vitest';
import assert from 'node:assert/strict';
import { enterSends } from './composer-keys.ts';

const key = (k: string, mods: Partial<KeyboardEvent> = {}) => ({
  key: k, shiftKey: false, ctrlKey: false, altKey: false, metaKey: false, isComposing: false, keyCode: k === 'Enter' ? 13 : 65, ...mods,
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
  ])('never sends the Enter that confirms an IME conversion (%s)', (_, mods) => assert.equal(enterSends(key('Enter', mods), true), false));
});
