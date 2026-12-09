// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, it } from 'vitest';
import assert from 'node:assert/strict';
import { clampWidth, loadWidths, PANELS, ResizeHandle, setWidth, STEP, type Panel } from './Resize.tsx';
import { fire, render } from '../../test/render.ts';

const root = document.documentElement.style;
const pref = (p: Panel): string => root.getPropertyValue(p.prop);
const kept = (p: Panel): string | null => localStorage.getItem(p.key);

// a fake layout: column p as wide as its variable says, else its default, at most `room` (what the window leaves it, which
// the function it returns changes)
function column(p: Panel, def: number, room = Infinity): (r: number) => void {
  const el = document.body.appendChild(document.createElement('div'));
  el.id = p.id;
  el.getBoundingClientRect = () => ({ width: Math.min(room, parseFloat(pref(p)) || def) }) as DOMRect;
  return (r) => { room = r; };
}
/** Column p's handle, rendered, ready for a pointer to capture. */
async function handle(p: Panel): Promise<{ h: HTMLElement; unmount: () => Promise<void> }> {
  const { container, unmount } = await render(<ResizeHandle panel={p} className="" />);
  const h = container.querySelector<HTMLElement>('[role="separator"]')!;
  h.setPointerCapture = () => {};
  return { h, unmount };
}
const key = (el: HTMLElement, k: string) => fire(() => el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true })));
const pointer = (el: HTMLElement, type: string, clientX: number, pointerId = 1) =>
  fire(() => el.dispatchEvent(new PointerEvent(type, { clientX, pointerId, button: 0, bubbles: true })));

afterEach(() => {
  for (const p of Object.values(PANELS)) setWidth(p, null);
  document.body.replaceChildren();
});

describe('widths', () => {
  it.each<[keyof typeof PANELS, number, number]>([
    ['desk', 100, 220],
    ['desk', 9999, 560],
    ['desk', 333.6, 334],
    ['topics', 0, 280],
    ['topics', 800, 560],
  ])('clamps the %s column at %d to its limits, whole pixels', (p, w, want) => {
    assert.equal(clampWidth(PANELS[p], w), want);
  });

  it("keeps a width, clamped, in this browser and on the root's variable", () => {
    setWidth(PANELS.desk, 9999);
    assert.equal(kept(PANELS.desk), '560');
    assert.equal(pref(PANELS.desk), '560px');
  });

  it('puts the default back for a null width', () => {
    setWidth(PANELS.desk, 300);
    setWidth(PANELS.desk, null);
    assert.equal(kept(PANELS.desk), null);
    assert.equal(pref(PANELS.desk), '');
  });

  it('sets the kept widths at load, clamped', () => {
    localStorage.setItem('herdr_desk_w', '100');
    localStorage.setItem('herdr_thread_w', '720'); // the topics pane's
    loadWidths();
    assert.equal(pref(PANELS.desk), '220px');
    assert.equal(pref(PANELS.topics), '560px');
  });

  it('takes junk kept as no width', () => {
    localStorage.setItem('herdr_desk_w', 'wide');
    loadWidths();
    assert.equal(pref(PANELS.desk), '');
  });

  it("has style.css's floors and defaults", () => {
    const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../../style.css'), 'utf8');
    assert.match(css, /--desk-w: max\(220px, min\(var\(--desk-pref, 300px\)/);
    assert.match(css, /--topics-w: max\(280px, min\(var\(--topics-pref, 360px\)/);
    assert.match(css, /100vw - 68px - 336px - var\(--topics-room, 0px\)/, "the Desk's column leaves the pane its room");
    assert.match(css, /--topics-room: 280px/);
    assert.equal(PANELS.topics.min, 280);
    assert.equal(PANELS.desk.min, 220);
  });
});

describe('ResizeHandle — keys', () => {
  it("is a focusable vertical separator with its column's limits and width", async () => {
    column(PANELS.desk, 300);
    const { h } = await handle(PANELS.desk);
    assert.deepEqual(['aria-orientation', 'aria-controls', 'aria-valuemin', 'aria-valuemax', 'aria-valuenow', 'tabindex'].map((a) => h.getAttribute(a)),
      ['vertical', 'desk-panel', '220', '560', '300', '0']);
  });

  it("widens the Desk's column with → and keeps the width", async () => {
    column(PANELS.desk, 300);
    const { h } = await handle(PANELS.desk);
    await key(h, 'ArrowRight');
    assert.equal(pref(PANELS.desk), `${300 + STEP}px`);
    assert.equal(kept(PANELS.desk), String(300 + STEP));
    assert.equal(h.getAttribute('aria-valuenow'), String(300 + STEP));
  });

  it("narrows the Desk's column with ←", async () => {
    column(PANELS.desk, 300);
    const { h } = await handle(PANELS.desk);
    await key(h, 'ArrowLeft');
    assert.equal(kept(PANELS.desk), String(300 - STEP));
  });

  it('takes no key but the arrows', async () => {
    column(PANELS.desk, 300);
    const { h } = await handle(PANELS.desk);
    await key(h, 'Enter');
    assert.equal(pref(PANELS.desk), '');
    assert.equal(kept(PANELS.desk), null);
  });

  it('widens the right pane with ← and narrows it with →, its edge being its left', async () => {
    column(PANELS.topics, 360);
    const { h } = await handle(PANELS.topics);
    await key(h, 'ArrowLeft');
    assert.equal(pref(PANELS.topics), `${360 + STEP}px`);
    await key(h, 'ArrowRight');
    await key(h, 'ArrowRight');
    assert.equal(kept(PANELS.topics), String(360 - STEP));
  });

  it('keeps the kept width when a nudge has no room in the window', async () => {
    setWidth(PANELS.desk, 300);
    column(PANELS.desk, 300, 220); // a narrow window: drawn at its floor
    const { h } = await handle(PANELS.desk);
    assert.equal(h.getAttribute('aria-valuenow'), '220');
    await key(h, 'ArrowLeft'); // narrower than its floor: nothing moves
    await key(h, 'ArrowRight'); // wider than the room: nothing moves
    assert.equal(kept(PANELS.desk), '300');
    assert.equal(pref(PANELS.desk), '300px');
  });

  it('puts the default back at a double click', async () => {
    column(PANELS.desk, 300);
    const { h } = await handle(PANELS.desk);
    await key(h, 'ArrowRight');
    await fire(() => h.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })));
    assert.equal(pref(PANELS.desk), '');
    assert.equal(kept(PANELS.desk), null);
  });
});

describe('ResizeHandle — drags', () => {
  it('shows a drag as it goes and keeps the width only as it ends', async () => {
    column(PANELS.desk, 300);
    const { h } = await handle(PANELS.desk);
    await pointer(h, 'pointerdown', 300);
    await pointer(h, 'pointermove', 340);
    assert.equal(pref(PANELS.desk), '340px');
    assert.equal(kept(PANELS.desk), null);
    await pointer(h, 'lostpointercapture', 340);
    assert.equal(kept(PANELS.desk), '340');
  });

  it('widens the right pane dragged left', async () => {
    column(PANELS.topics, 360);
    const { h } = await handle(PANELS.topics);
    await pointer(h, 'pointerdown', 500);
    await pointer(h, 'pointermove', 400);
    await pointer(h, 'lostpointercapture', 400);
    assert.equal(kept(PANELS.topics), '460');
  });

  it('ignores a second pointer while one drags', async () => {
    column(PANELS.desk, 300);
    const { h } = await handle(PANELS.desk);
    await pointer(h, 'pointerdown', 300);
    await pointer(h, 'pointermove', 340);
    await pointer(h, 'pointerdown', 500, 2);
    await pointer(h, 'pointermove', 500, 2);
    await pointer(h, 'lostpointercapture', 500, 2);
    assert.equal(pref(PANELS.desk), '340px');
  });

  it('keeps nothing for a drag back to where it began', async () => {
    column(PANELS.desk, 300);
    const { h } = await handle(PANELS.desk);
    await pointer(h, 'pointerdown', 300);
    await pointer(h, 'pointermove', 340);
    await pointer(h, 'pointermove', 300);
    await pointer(h, 'lostpointercapture', 300);
    assert.equal(pref(PANELS.desk), '');
    assert.equal(kept(PANELS.desk), null);
  });

  it('takes no arrow key while it drags', async () => {
    column(PANELS.desk, 300);
    const { h } = await handle(PANELS.desk);
    await pointer(h, 'pointerdown', 300);
    await key(h, 'ArrowRight');
    assert.equal(pref(PANELS.desk), '');
  });

  it('keeps nothing when the window moved the column under the pointer', async () => {
    setWidth(PANELS.desk, 280);
    const room = column(PANELS.desk, 300);
    const { h } = await handle(PANELS.desk);
    await pointer(h, 'pointerdown', 280);
    room(250);
    await pointer(h, 'pointermove', 281);
    await pointer(h, 'lostpointercapture', 281);
    assert.equal(kept(PANELS.desk), '280');
    assert.equal(pref(PANELS.desk), '280px');
  });

  it('puts the kept width back when it goes mid-drag', async () => {
    setWidth(PANELS.desk, 280);
    column(PANELS.desk, 300);
    const { h, unmount } = await handle(PANELS.desk);
    await pointer(h, 'pointerdown', 280);
    await pointer(h, 'pointermove', 400);
    await unmount();
    assert.equal(pref(PANELS.desk), '280px');
    assert.equal(kept(PANELS.desk), '280');
  });
});
