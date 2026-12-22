// @vitest-environment happy-dom
// desk/desk-keys.ts: Ctrl+1…9 on a PC opens the N-th Desk in the rail's order, from the composer too; never a key an IME
// takes, nor on a touch device, and a number with no Desk is left to the browser.
import { beforeEach, describe, it, vi } from 'vitest';
import assert from 'node:assert/strict';
import { store } from '../shared/store.ts';
import type { AppState } from '../types.ts';
import './desk-keys.ts';

let desktop = true;
beforeEach(() => {
  desktop = true;
  vi.stubGlobal('matchMedia', (q: string) => ({ matches: q === '(hover: hover) and (pointer: fine)' && desktop }));
  store.appState = { orchestrators: [{ name: 'personal' }, { name: 'work' }, { name: 'side' }] } as AppState;
  location.hash = '#/desk/personal';
  document.body.innerHTML = '<textarea></textarea>';
});

/** keydown `code` with Ctrl (unless `init` says otherwise) in the composer: whether the page took it (preventDefault) */
const press = (code: string, init: KeyboardEventInit = {}): boolean => {
  const e = new KeyboardEvent('keydown', { code, ctrlKey: true, bubbles: true, cancelable: true, ...init });
  document.querySelector('textarea')!.dispatchEvent(e);
  return e.defaultPrevented;
};

describe('Ctrl+1…9', () => {
  it('opens the N-th Desk, in the rail\'s order, from the composer', () => {
    assert.ok(press('Digit2') === true);
    assert.equal(location.hash, '#/desk/work');
    assert.ok(press('Digit3') === true);
    assert.equal(location.hash, '#/desk/side');
    assert.ok(press('Digit1') === true);
    assert.equal(location.hash, '#/desk/personal');
  });

  it('leaves a number with no Desk to the browser', () => {
    assert.ok(press('Digit4') === false);
    assert.ok(press('Digit9') === false);
    assert.equal(location.hash, '#/desk/personal');
  });

  it.each([
    ['without Ctrl', { ctrlKey: false }],
    ['with Shift', { shiftKey: true }],
    ['with Alt', { altKey: true }],
    ['with Meta', { metaKey: true }],
    ['during an IME conversion', { isComposing: true }],
    // Safari fires the key that confirms a conversion after compositionend, isComposing false
    ['as an IME\'s key (keyCode 229)', { keyCode: 229 }],
  ])('does nothing %s', (_, init) => {
    assert.ok(press('Digit2', init) === false);
    assert.equal(location.hash, '#/desk/personal');
  });

  it('does nothing on other keys', () => {
    assert.ok(press('Digit0') === false);
    assert.ok(press('KeyA') === false);
    assert.equal(location.hash, '#/desk/personal');
  });

  it('does nothing on a touch device', () => {
    desktop = false;
    assert.ok(press('Digit2') === false);
    assert.equal(location.hash, '#/desk/personal');
  });

  it('does nothing before the first State', () => {
    store.appState = null;
    assert.ok(press('Digit1') === false);
  });
});
