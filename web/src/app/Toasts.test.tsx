// @vitest-environment happy-dom

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, vi } from 'vitest';
import { fire, render } from '../../test/render.ts';
import { clearToasts, showToast } from '../shared/notify.ts';
import { Toasts } from './Toasts.tsx';

const toasts = (): HTMLElement[] => [...document.querySelectorAll<HTMLElement>('.toast')];
const titles = (): string[] => toasts().map((t) => t.querySelector('.mantine-Notification-title')!.textContent!);
const fading = (): boolean[] => toasts().map((t) => t.classList.contains('fading'));
const tick = (ms: number): Promise<void> =>
  fire(() => {
    vi.advanceTimersByTime(ms);
  });
const dismiss = (el: ParentNode): Promise<void> =>
  fire(() => el.querySelector<HTMLElement>('button[aria-label="Dismiss"]')!.click());

/** A finger from x=100 to 100+dx, then lifted. */
async function swipe(el: HTMLElement, dx: number): Promise<void> {
  const touch = (type: string, x?: number) =>
    el.dispatchEvent(
      new TouchEvent(type, { bubbles: true, touches: x === undefined ? [] : [{ clientX: x } as Touch] }),
    );
  await fire(() => {
    touch('touchstart', 100);
    touch('touchmove', 100 + dx);
    touch('touchend');
  });
}

let unmount: () => Promise<void>;
beforeEach(() => {
  vi.useFakeTimers();
  clearToasts();
});
afterEach(async () => {
  await unmount();
  vi.useRealTimers();
});

describe('Toasts', () => {
  beforeEach(async () => {
    ({ unmount } = await render(<Toasts />));
  });
  /** The one toast shown for `title` and `body`. */
  async function one(title = 't', body = ''): Promise<HTMLElement> {
    await fire(() => showToast(title, body));
    const [t] = toasts();
    assert.equal(t.parentElement!.children.length, 1);
    return t;
  }

  it.each<[string, (t: HTMLElement) => void]>([
    ["draws a toast as Mantine's Notification", (t) => assert.ok(t.classList.contains('mantine-Notification-root'))],
    ['gives it a ✕ named Dismiss', (t) => assert.ok(t.querySelector('button[aria-label="Dismiss"]'))],
    // #toast-container is the live region: an alert role would have a toast read out twice
    ['gives it no alert role', (t) => assert.equal(t.getAttribute('role'), 'none')],
  ])('%s', async (_, check) => check(await one()));

  it('draws its title and its body as text', async () => {
    const t = await one('A <b>', 'x & y');
    assert.equal(titles()[0], 'A <b>');
    assert.equal(t.querySelector('.mantine-Notification-description')!.innerHTML, 'x &amp; y');
  });

  it('keeps the newest 10', async () => {
    for (let i = 1; i <= 12; i++) await fire(() => showToast(`t${i}`, ''));
    assert.deepEqual(
      titles(),
      Array.from({ length: 10 }, (_, i) => `t${i + 3}`),
    );
  });

  it('fades a toast out after 4s', async () => {
    await one();
    await tick(3999);
    assert.deepEqual(fading(), [false]);
    await tick(1);
    assert.deepEqual(fading(), [true]);
  });

  it('takes a toast away 300ms after it began to fade', async () => {
    await one();
    await tick(4000 + 299);
    assert.equal(toasts().length, 1);
    await tick(1);
    assert.equal(toasts().length, 0);
  });

  it('fades a toast out at once on its ✕', async () => {
    const t = await one();
    await dismiss(t);
    assert.deepEqual(fading(), [true]);
    await tick(300);
    assert.equal(toasts().length, 0);
  });

  it.each([
    ['dismisses', 73, true],
    ['keeps', 71, false],
  ] as const)('%s a toast on a right swipe of %spx, the edge at 72px', async (_, dx, gone) => {
    const t = await one();
    await swipe(t, dx);
    assert.equal(t.style.transform, gone ? 'translateX(120%)' : '');
    await tick(150);
    assert.equal(toasts().length, gone ? 0 : 1);
  });
});

// happy-dom has no layout: a toast's height and the box's cap are set by the test, and the newest
// toast's entry slide (its transform) adds to the box's scrollHeight until its animation ends.
describe('#toast-container', () => {
  let box: HTMLElement;
  let slide: number;
  /** The box capped at `cap` (its max-height), each toast `per` px tall. */
  async function draw(cap: string, per: number): Promise<void> {
    ({ unmount } = await render(
      <div id="toast-container">
        <Toasts />
      </div>,
    ));
    box = document.getElementById('toast-container')!;
    slide = 8;
    box.style.maxHeight = cap;
    Object.defineProperty(box, 'clientHeight', {
      get: () => Math.min(per * box.children.length, Math.floor(parseFloat(cap))),
    });
    Object.defineProperty(box, 'scrollHeight', { get: () => per * box.children.length + slide });
  }
  const overflow = (): boolean => box.hasAttribute('data-overflow');
  const show = (n: number): Promise<void> =>
    fire(() => {
      for (let i = 0; i < n; i++) showToast(`t${i}`, '');
    });

  // marked, its scrollbar takes the mouse (style.css)
  it.each([
    ['is marked while the stack overflows', '250px', 100, 3, true],
    ['is not marked while not full, though the newest toast’s slide overflows it', '250px', 100, 2, false],
    ['counts a fractional cap as full at its rounded-down clientHeight', '250.4px', 125, 2, true],
  ] as const)('%s', async (_, cap, per, n, marked) => {
    await draw(cap, per);
    await show(n);
    assert.equal(overflow(), marked);
  });

  it('is unmarked as a toast goes', async () => {
    await draw('250px', 100);
    await show(3);
    await dismiss(box);
    await tick(300);
    assert.equal(overflow(), false);
  });

  it('is unmarked once the newest toast’s slide ends in a box just full', async () => {
    await draw('250.4px', 125);
    await show(2);
    slide = 0;
    await fire(() => box.lastElementChild!.dispatchEvent(new Event('animationend', { bubbles: true })));
    assert.equal(overflow(), false);
  });
});
