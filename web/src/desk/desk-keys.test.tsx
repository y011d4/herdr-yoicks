// @vitest-environment happy-dom
// desk/desk-keys.ts: on a PC Ctrl+1…9 is the app's, never the browser's tab switch: the N-th Desk in the rail's order,
// from the composer too, when there is one and the rail is in reach (no dialog over it, not the token screen), else
// nothing. Never a key an IME takes, nor on a touch device: those are left as they are.

import assert from 'node:assert/strict';
import { beforeEach, describe, it, onTestFinished, vi } from 'vitest';
import { fire, render } from '../../test/render.ts';
import { confirmModal, Modals } from '../app/Modals.tsx';
import { RowSheet } from '../shared/RowTouch.tsx';
import { store } from '../shared/store.ts';
import type { AppState } from '../types.ts';
import './desk-keys.ts';

let desktop = true;
beforeEach(() => {
  desktop = true;
  vi.stubGlobal('matchMedia', (q: string) => ({ matches: q === '(hover: hover) and (pointer: fine)' && desktop }));
  store.appState = { orchestrators: [{ name: 'personal' }, { name: 'work' }, { name: 'side' }] } as AppState;
  store.view.screen = 'pane';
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
  it("opens the N-th Desk, in the rail's order, from the composer", () => {
    assert.ok(press('Digit2') === true);
    assert.equal(location.hash, '#/desk/work');
    assert.ok(press('Digit3') === true);
    assert.equal(location.hash, '#/desk/side');
    assert.ok(press('Digit1') === true);
    assert.equal(location.hash, '#/desk/personal');
  });

  it("does nothing on a number with no Desk, the browser's tab switch included", () => {
    assert.ok(press('Digit4') === true);
    assert.ok(press('Digit9') === true);
    assert.equal(location.hash, '#/desk/personal');
  });

  it("does nothing while a dialog covers the rail: a Clear's confirm stays over its own Desk", async () => {
    const { unmount } = await render(<Modals />);
    onTestFinished(unmount);
    let answered: Promise<boolean> | undefined;
    await fire(() => {
      answered = confirmModal('Clear the conversation?', 'Starts afresh.', 'Clear', true);
    });
    assert.ok(press('Digit2') === true);
    assert.equal(location.hash, '#/desk/personal');
    await fire(() => document.querySelector<HTMLElement>('#cf-cancel')!.click());
    assert.equal(await answered, false);
    assert.ok(press('Digit2') === true); // closed: in reach again
    assert.equal(location.hash, '#/desk/work');
  });

  it("does nothing while a row's sheet covers it (a long press on a touchscreen PC)", async () => {
    const { unmount } = await render(
      <RowSheet
        title="Review the PR"
        label="To-do item"
        hook={{ 'data-todo-sheet': 't1' }}
        groups={[]}
        close={() => {}}
      />,
    );
    onTestFinished(unmount);
    assert.ok(press('Digit2') === true);
    assert.equal(location.hash, '#/desk/personal');
  });

  it('does nothing on the token screen, whose State is a stale one', () => {
    store.view.screen = 'token';
    assert.ok(press('Digit2') === true);
    assert.equal(location.hash, '#/desk/personal');
  });

  it('does nothing before the first State', () => {
    store.appState = null;
    assert.ok(press('Digit1') === true);
    assert.equal(location.hash, '#/desk/personal');
  });

  it.each([
    ['without Ctrl', { ctrlKey: false }],
    ['with Shift', { shiftKey: true }],
    ['with Alt', { altKey: true }],
    ['with Meta', { metaKey: true }],
    ['during an IME conversion', { isComposing: true }],
    // Safari fires the key that confirms a conversion after compositionend, isComposing false
    ["as an IME's key (keyCode 229)", { keyCode: 229 }],
  ])('leaves the key alone %s', (_, init) => {
    assert.ok(press('Digit2', init) === false);
    assert.equal(location.hash, '#/desk/personal');
  });

  it('leaves other keys alone', () => {
    assert.ok(press('Digit0') === false);
    assert.ok(press('KeyA') === false);
    assert.equal(location.hash, '#/desk/personal');
  });

  it('leaves the key alone on a touch device', () => {
    desktop = false;
    assert.ok(press('Digit2') === false);
    assert.equal(location.hash, '#/desk/personal');
  });
});
