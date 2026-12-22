// @vitest-environment happy-dom

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, type Mock, vi } from 'vitest';
import { fire, render } from '../../test/render.ts';
import { Token } from './Token.tsx';

// The 401 → token screen, its topbar and banner: App.test.tsx / App.token.test.tsx.
describe('Token', () => {
  let onToken: Mock<(token: string) => void>;
  let view: Awaited<ReturnType<typeof render>>;
  const $ = <T extends HTMLElement>(sel: string): T => view.container.querySelector<T>(sel)!;
  const submit = (value: string): Promise<void> => {
    $<HTMLInputElement>('#token-input').value = value;
    return fire(() => $<HTMLFormElement>('#token-form').requestSubmit());
  };
  beforeEach(async () => {
    onToken = vi.fn();
    view = await render(<Token onToken={onToken} />);
  });
  afterEach(() => view.unmount());

  it('asks for the token the bridge printed when given no message', () =>
    assert.match($('.login-subtitle').textContent!, /Enter the access token/));

  it.each([
    ['submits the entered token trimmed', '  tok-1 ', [['tok-1']]],
    ['never submits a blank token', '   ', []],
  ])('%s', async (_, typed, calls) => {
    await submit(typed);
    assert.deepEqual(onToken.mock.calls, calls);
  });

  it('has its eye in the tab order', () =>
    assert.equal($<HTMLButtonElement>('button[aria-label="Toggle password visibility"]').tabIndex, 0));

  it.each([
    ['Enter', 'Enter'],
    ['Space', ' '],
  ])("toggles the token's visibility on %s on its eye", async (_, key) => {
    const eye = $('button[aria-label="Toggle password visibility"]');
    const press = () => fire(() => eye.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })));
    await press();
    assert.equal($<HTMLInputElement>('#token-input').type, 'text');
    await press();
    assert.equal($<HTMLInputElement>('#token-input').type, 'password');
  });

  it("gives the field and Connect the theme's touch height (theme.ts)", () => {
    const height = (el: Element | null, prop: string): string =>
      (el as HTMLElement | null)?.style.getPropertyValue(prop) ?? 'none';
    assert.equal(
      height($('#token-input').closest(`[style*="--input-height"]`), '--input-height'),
      'calc(2.75rem * var(--mantine-scale))',
    );
    assert.equal(height($('button[type="submit"]'), '--button-height'), 'calc(2.75rem * var(--mantine-scale))');
  });
});
