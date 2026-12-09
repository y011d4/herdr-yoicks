import { describe, it } from 'vitest';
import assert from 'node:assert/strict';
import { enterSends } from './composer-keys.ts';

const key = (k: string, mods: Partial<KeyboardEvent> = {}) => ({
  key: k, shiftKey: false, ctrlKey: false, altKey: false, metaKey: false, isComposing: false, keyCode: k === 'Enter' ? 13 : 65, ...mods,
});

describe('enterSends', () => {
  it('sends on Enter on a PC', () => {
    assert.equal(enterSends(key('Enter'), true), true);
  });

  it.each(['shiftKey', 'ctrlKey', 'altKey', 'metaKey'] as const)('leaves Enter with %s to insert a newline', (m) => {
    assert.equal(enterSends(key('Enter', { [m]: true }), true), false);
  });

  it.each([
    ['isComposing', { isComposing: true }],
    // Safari fires it after compositionend, so isComposing is false
    ['keyCode 229', { keyCode: 229 }],
  ])('never sends the Enter that confirms an IME conversion (%s)', (_, mods) => {
    assert.equal(enterSends(key('Enter', mods), true), false);
  });

  it('ignores other keys', () => {
    assert.equal(enterSends(key('a'), true), false);
  });

  it('never sends on a touch device', () => {
    assert.equal(enterSends(key('Enter'), false), false);
  });
});
