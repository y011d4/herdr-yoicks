// @vitest-environment happy-dom
// ui/Resize.tsx, a PC's handles on the Desk's column and the right pane (its topics): the width clamped to its column's
// limits, kept in localStorage and on the root's CSS variable (null: the default again), ←/→ on a focused handle, a double
// click.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, it } from 'vitest';
import assert from 'node:assert/strict';
import { clampWidth, loadWidths, PANELS, ResizeHandle, setWidth, STEP, type Panel } from '../src/ui/Resize.tsx';
import { fire, render } from './render.ts';

const root = document.documentElement.style;
const pref = (p: Panel): string => root.getPropertyValue(p.prop);

// a fake layout: column p as wide as its variable says, else its default, at most `room` (what the window leaves it, which
// the function it returns changes)
function column(p: Panel, def: number, room = Infinity): (r: number) => void {
  const el = document.body.appendChild(document.createElement('div'));
  el.id = p.id;
  el.getBoundingClientRect = () => ({ width: Math.min(room, parseFloat(pref(p)) || def) }) as DOMRect;
  return (r) => { room = r; }; // the window resized
}
const key = (el: HTMLElement, k: string) => fire(() => el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true })));
const pointer = (el: HTMLElement, type: string, clientX: number, pointerId = 1) =>
  fire(() => el.dispatchEvent(new PointerEvent(type, { clientX, pointerId, button: 0, bubbles: true })));

afterEach(() => {
  for (const p of Object.values(PANELS)) setWidth(p, null);
  document.body.replaceChildren();
});

describe('resizable columns', () => {
  it('clamps a width to its column’s limits, whole pixels', () => {
    assert.equal(clampWidth(PANELS.desk, 100), 220);
    assert.equal(clampWidth(PANELS.desk, 9999), 560);
    assert.equal(clampWidth(PANELS.desk, 333.6), 334);
    assert.equal(clampWidth(PANELS.topics, 0), 280);
    assert.equal(clampWidth(PANELS.topics, 800), 560);
  });

  it("keeps a width in this browser and on the root's variable; null puts the default back", () => {
    setWidth(PANELS.desk, 9999);
    assert.equal(localStorage.getItem('herdr_desk_w'), '560');
    assert.equal(pref(PANELS.desk), '560px');
    setWidth(PANELS.desk, null);
    assert.equal(localStorage.getItem('herdr_desk_w'), null);
    assert.equal(pref(PANELS.desk), '');
  });

  it('sets the kept widths at load, clamped; junk is no width', () => {
    localStorage.setItem('herdr_desk_w', '100');
    localStorage.setItem('herdr_thread_w', '720'); // the right pane's, as Recent activity left it
    loadWidths();
    assert.equal(pref(PANELS.desk), '220px');
    assert.equal(pref(PANELS.topics), '560px');
    setWidth(PANELS.desk, null);
    localStorage.setItem('herdr_desk_w', 'wide');
    loadWidths();
    assert.equal(pref(PANELS.desk), '');
  });

  it('resizes with the arrow keys the way its edge moves, keeps it, and resets on a double click', async () => {
    column(PANELS.desk, 300);
    const { container } = await render(<ResizeHandle panel={PANELS.desk} className="" />);
    const desk = container.querySelector<HTMLElement>('[role="separator"]')!;
    assert.deepEqual(['aria-orientation', 'aria-controls', 'aria-valuemin', 'aria-valuemax', 'aria-valuenow', 'tabindex'].map((a) => desk.getAttribute(a)),
      ['vertical', 'desk-panel', '220', '560', '300', '0']);

    await key(desk, 'ArrowRight'); // the Desk's right edge: → widens it
    assert.equal(pref(PANELS.desk), `${300 + STEP}px`);
    assert.equal(localStorage.getItem('herdr_desk_w'), String(300 + STEP));
    assert.equal(desk.getAttribute('aria-valuenow'), String(300 + STEP));
    await key(desk, 'ArrowLeft');
    await key(desk, 'ArrowLeft');
    assert.equal(localStorage.getItem('herdr_desk_w'), String(300 - STEP));
    await key(desk, 'Enter'); // only the arrows
    assert.equal(pref(PANELS.desk), `${300 - STEP}px`);
    // the right pane's left edge: ← widens it
    column(PANELS.topics, 360);
    const side = (await render(<ResizeHandle panel={PANELS.topics} className="" />)).container.querySelector<HTMLElement>('[role="separator"]')!;
    await key(side, 'ArrowLeft');
    assert.equal(pref(PANELS.topics), `${360 + STEP}px`);
    await key(side, 'ArrowRight');
    await key(side, 'ArrowRight');
    assert.equal(localStorage.getItem('herdr_thread_w'), String(360 - STEP));
    side.setPointerCapture = () => {};
    await pointer(side, 'pointerdown', 500); // dragged left: wider
    await pointer(side, 'pointermove', 400);
    await pointer(side, 'lostpointercapture', 400);
    assert.equal(localStorage.getItem('herdr_thread_w'), String(360 - STEP + 100));

    await fire(() => desk.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })));
    assert.equal(pref(PANELS.desk), '');
    assert.equal(localStorage.getItem('herdr_desk_w'), null);
  });

  it("keeps a width only where the drawn one moved: a nudge the window has no room for leaves the kept one", async () => {
    setWidth(PANELS.desk, 300);
    column(PANELS.desk, 300, 220); // a narrow window: drawn at its floor
    const { container } = await render(<ResizeHandle panel={PANELS.desk} className="" />);
    const h = container.querySelector<HTMLElement>('[role="separator"]')!;
    assert.equal(h.getAttribute('aria-valuenow'), '220');
    await key(h, 'ArrowLeft'); // narrower than its floor: nothing moves
    await key(h, 'ArrowRight'); // wider than the room: nothing moves
    assert.equal(localStorage.getItem('herdr_desk_w'), '300');
    assert.equal(pref(PANELS.desk), '300px');
  });

  it('drags with one pointer, keeps the width it ends on, and none for a drag back to where it began', async () => {
    const room = column(PANELS.desk, 300);
    const { container, unmount } = await render(<ResizeHandle panel={PANELS.desk} className="" />);
    const h = container.querySelector<HTMLElement>('[role="separator"]')!;
    h.setPointerCapture = () => {};
    await pointer(h, 'pointerdown', 300);
    await pointer(h, 'pointermove', 340);
    assert.equal(pref(PANELS.desk), '340px', 'shown as it drags');
    assert.equal(localStorage.getItem('herdr_desk_w'), null, 'kept only as it ends');
    await pointer(h, 'pointerdown', 500, 2); // another finger: not its drag
    await pointer(h, 'pointermove', 500, 2);
    await pointer(h, 'lostpointercapture', 500, 2);
    assert.equal(pref(PANELS.desk), '340px');
    await pointer(h, 'pointermove', 300); // back where it began
    await pointer(h, 'lostpointercapture', 300);
    assert.equal(pref(PANELS.desk), '');
    assert.equal(localStorage.getItem('herdr_desk_w'), null);

    await pointer(h, 'pointerdown', 300);
    await pointer(h, 'pointermove', 280);
    await pointer(h, 'lostpointercapture', 280);
    assert.equal(localStorage.getItem('herdr_desk_w'), '280');
    // the column moved under the pointer (the window resized), a pixel's move and no arrow key while it drags: nothing kept
    await pointer(h, 'pointerdown', 280);
    await key(h, 'ArrowRight');
    assert.equal(pref(PANELS.desk), '280px', 'no key while it drags');
    room(250);
    await pointer(h, 'pointermove', 281);
    await pointer(h, 'lostpointercapture', 281);
    assert.equal(localStorage.getItem('herdr_desk_w'), '280');
    assert.equal(pref(PANELS.desk), '280px');
    room(Infinity);
    // gone mid-drag: the kept width again
    await pointer(h, 'pointerdown', 280);
    await pointer(h, 'pointermove', 400);
    await unmount();
    assert.equal(pref(PANELS.desk), '280px');
    assert.equal(localStorage.getItem('herdr_desk_w'), '280');
  });

  it("has style.css's limits: its floors and its defaults", () => {
    const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../style.css'), 'utf8');
    assert.match(css, /--desk-w: max\(220px, min\(var\(--desk-pref, 300px\)/);
    assert.match(css, /--topics-w: max\(280px, min\(var\(--topics-pref, 360px\)/);
    assert.match(css, /100vw - 68px - 336px - var\(--topics-room, 0px\)/, "the Desk's column leaves the pane its room");
    assert.match(css, /--topics-room: 280px/);
    assert.equal(PANELS.topics.min, 280);
    assert.equal(PANELS.desk.min, 220);
  });
});
