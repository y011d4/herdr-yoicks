// @vitest-environment happy-dom

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, it } from 'vitest';
import { fire, render } from '../../test/render.ts';
import { clampWidth, loadWidths, PANELS, type Panel, ResizeHandle, STEP, setWidth } from './Resize.tsx';

const root = document.documentElement.style;
const pref = (p: Panel): string => root.getPropertyValue(p.prop);
const kept = (p: Panel): string | null => localStorage.getItem(p.key);
/** column p's width as drawn (the root's variable) and as kept in this browser */
const widths = (p: Panel): [string, string | null] => [pref(p), kept(p)];

/** Column p's handle, rendered, ready for a pointer to capture, over a fake layout: column p as wide as its variable
 *  says, else `def`, at most `room` (what the window leaves it, which `room` returned changes); a part of a column as many
 *  hundredths of the 800px under what is over it (100px). */
async function handle(
  p: Panel,
  def: number,
  room = Infinity,
): Promise<{ h: HTMLElement; unmount: () => Promise<void>; room: (r: number) => void }> {
  const column = document.body.appendChild(document.createElement('div'));
  column.getBoundingClientRect = () => ({ bottom: 900 }) as DOMRect;
  const el = column.appendChild(document.createElement('div'));
  el.id = p.id;
  el.getBoundingClientRect = () => {
    const n = Math.min(room, parseFloat(pref(p)) || def);
    return { width: n, height: n * 8, top: 100 } as DOMRect;
  };
  const { container, unmount } = await render(<ResizeHandle panel={p} className="" />);
  const h = container.querySelector<HTMLElement>('[role="separator"]')!;
  h.setPointerCapture = () => {};
  return {
    h,
    unmount,
    room: (r) => {
      room = r;
    },
  };
}
const key = (el: HTMLElement, k: string) =>
  fire(() => el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true })));
const pointer = (el: HTMLElement, type: string, clientX: number, pointerId = 1, clientY = 0) =>
  fire(() => el.dispatchEvent(new PointerEvent(type, { clientX, clientY, pointerId, button: 0, bubbles: true })));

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
    ['split', 5, 20],
    ['split', 95, 80],
    ['needs', 5, 20],
    ['needs', 95, 80],
  ])('clamps the %s column at %d to its limits, whole pixels', (p, w, want) =>
    assert.equal(clampWidth(PANELS[p], w), want),
  );

  it("keeps a width, clamped, in this browser and on the root's variable", () => {
    setWidth(PANELS.desk, 9999);
    assert.deepEqual(widths(PANELS.desk), ['560px', '560']);
  });

  it('puts the default back for a null width', () => {
    setWidth(PANELS.desk, 300);
    setWidth(PANELS.desk, null);
    assert.deepEqual(widths(PANELS.desk), ['', null]);
  });

  it('sets the kept widths at load, clamped', () => {
    localStorage.setItem('herdr_desk_w', '100');
    localStorage.setItem('herdr_thread_w', '720'); // the topics pane's
    localStorage.setItem('herdr_topics_h', '70');
    localStorage.setItem('herdr_needs_h', '9');
    loadWidths();
    assert.deepEqual(Object.values(PANELS).map(pref), ['220px', '560px', '70', '20']);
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
    assert.deepEqual([PANELS.topics.min, PANELS.desk.min], [280, 220]);
  });

  it("has the Desk's column in two halves until its handle is moved, on a PC only (style.css)", () => {
    const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../../style.css'), 'utf8');
    const pc = css.indexOf('@media (min-width: 1024px)');
    const [upper, lower] = [
      `flex: var(${PANELS.needs.prop}, 50) 1 0px`,
      `flex-grow: calc(100 - var(${PANELS.needs.prop}, 50))`,
    ].map((r) => css.indexOf(r));
    assert.ok(pc > 0 && upper > pc && lower > upper, String([pc, upper, lower]));
  });
});

describe('ResizeHandle', () => {
  describe("the Desk's column's, 300px wide", () => {
    let h: HTMLElement;
    beforeEach(async () => {
      ({ h } = await handle(PANELS.desk, 300));
    });

    it("is a focusable vertical separator with its column's limits and width", () => {
      assert.deepEqual(
        ['aria-orientation', 'aria-controls', 'aria-valuemin', 'aria-valuemax', 'aria-valuenow', 'tabindex'].map((a) =>
          h.getAttribute(a),
        ),
        ['vertical', 'desk-panel', '220', '560', '300', '0'],
      );
    });

    it.each([
      ['widens', 'ArrowRight', 300 + STEP],
      ['narrows', 'ArrowLeft', 300 - STEP],
    ])('%s it with %s and keeps the width', async (_, k, want) => {
      await key(h, k);
      assert.deepEqual(
        [...widths(PANELS.desk), h.getAttribute('aria-valuenow')],
        [`${want}px`, String(want), String(want)],
      );
    });

    it('takes no key but the arrows', async () => {
      await key(h, 'Enter');
      assert.deepEqual(widths(PANELS.desk), ['', null]);
    });

    it('puts the default back at a double click', async () => {
      await key(h, 'ArrowRight');
      await fire(() => h.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })));
      assert.deepEqual(widths(PANELS.desk), ['', null]);
    });

    it('shows a drag as it goes and keeps the width only as it ends', async () => {
      await pointer(h, 'pointerdown', 300);
      await pointer(h, 'pointermove', 340);
      assert.deepEqual(widths(PANELS.desk), ['340px', null]);
      await pointer(h, 'lostpointercapture', 340);
      assert.equal(kept(PANELS.desk), '340');
    });

    it('ignores a second pointer while one drags', async () => {
      await pointer(h, 'pointerdown', 300);
      await pointer(h, 'pointermove', 340);
      await pointer(h, 'pointerdown', 500, 2);
      await pointer(h, 'pointermove', 500, 2);
      await pointer(h, 'lostpointercapture', 500, 2);
      assert.equal(pref(PANELS.desk), '340px');
    });

    it('keeps nothing for a drag back to where it began', async () => {
      await pointer(h, 'pointerdown', 300);
      await pointer(h, 'pointermove', 340);
      await pointer(h, 'pointermove', 300);
      await pointer(h, 'lostpointercapture', 300);
      assert.deepEqual(widths(PANELS.desk), ['', null]);
    });

    it('takes no arrow key while it drags', async () => {
      await pointer(h, 'pointerdown', 300);
      await key(h, 'ArrowRight');
      assert.equal(pref(PANELS.desk), '');
    });
  });

  it('widens the right pane with ← and narrows it with →, its edge being its left', async () => {
    const { h } = await handle(PANELS.topics, 360);
    await key(h, 'ArrowLeft');
    assert.equal(pref(PANELS.topics), `${360 + STEP}px`);
    await key(h, 'ArrowRight');
    await key(h, 'ArrowRight');
    assert.equal(kept(PANELS.topics), String(360 - STEP));
  });

  it('widens the right pane dragged left', async () => {
    const { h } = await handle(PANELS.topics, 360);
    await pointer(h, 'pointerdown', 500);
    await pointer(h, 'pointermove', 400);
    await pointer(h, 'lostpointercapture', 400);
    assert.equal(kept(PANELS.topics), '460');
  });

  describe("the topics' over the pages, half of an 800px column", () => {
    const at = (y: number): [number, number, number] => [0, 1, y];
    let h: HTMLElement;
    let room: (r: number) => void;
    beforeEach(async () => {
      ({ h, room } = await handle(PANELS.split, 50));
    });

    it('is a horizontal separator, its value the share of the topics', () => {
      assert.deepEqual(
        ['aria-orientation', 'aria-controls', 'aria-valuemin', 'aria-valuemax', 'aria-valuenow', 'tabindex'].map((a) =>
          h.getAttribute(a),
        ),
        ['horizontal', 'topics-list', '20', '80', '50', '0'],
      );
    });

    it('moves down with ↓ and up with ↑, by no other arrow, and keeps the share', async () => {
      await key(h, 'ArrowDown');
      assert.deepEqual([...widths(PANELS.split), h.getAttribute('aria-valuenow')], ['52', '52', '52']);
      await key(h, 'ArrowUp');
      await key(h, 'ArrowUp');
      await key(h, 'ArrowRight');
      await key(h, 'ArrowLeft');
      assert.deepEqual(widths(PANELS.split), ['48', '48']);
    });

    it("moves by a hundredth at least, on a screen so high that an arrow's px are less than half of one", async () => {
      const el = document.getElementById(PANELS.split.id)!;
      el.parentElement!.getBoundingClientRect = () => ({ bottom: 4000 }) as DOMRect;
      el.getBoundingClientRect = () => ({ top: 0, height: 40 * (parseFloat(pref(PANELS.split)) || 50) }) as DOMRect;
      await key(h, 'ArrowDown');
      assert.deepEqual(widths(PANELS.split), ['51', '51']);
    });

    it('is dragged down and up, never past what leaves each list a fifth', async () => {
      await pointer(h, 'pointerdown', ...at(400));
      await pointer(h, 'pointermove', ...at(480));
      assert.deepEqual(widths(PANELS.split), ['60', null]);
      await pointer(h, 'pointermove', ...at(790));
      await pointer(h, 'lostpointercapture', ...at(790));
      assert.deepEqual(widths(PANELS.split), ['80', '80']);
      await fire(() => h.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })));
      assert.deepEqual(widths(PANELS.split), ['', null]);
    });

    it('keeps nothing while both lists fit, each as high as what is in it', async () => {
      room(12);
      await pointer(h, 'pointerdown', ...at(96));
      await pointer(h, 'pointermove', ...at(400));
      await pointer(h, 'lostpointercapture', ...at(400));
      await key(h, 'ArrowDown');
      assert.deepEqual([...widths(PANELS.split), h.getAttribute('aria-valuenow')], ['', null, '20']);
    });
  });

  it("moves the Desk's column's own share, what needs the user over the agents, apart from the topics'", async () => {
    setWidth(PANELS.split, 70);
    const { h } = await handle(PANELS.needs, 50);
    assert.deepEqual(
      ['aria-orientation', 'aria-controls', 'aria-valuenow'].map((a) => h.getAttribute(a)),
      ['horizontal', 'desk-needs', '50'],
    );
    await key(h, 'ArrowUp');
    assert.deepEqual(
      [widths(PANELS.needs), widths(PANELS.split)],
      [
        ['48', '48'],
        ['70', '70'],
      ],
    );
    await pointer(h, 'pointerdown', 0, 1, 484);
    await pointer(h, 'pointermove', 0, 1, 340);
    await pointer(h, 'lostpointercapture', 0, 1, 340);
    assert.deepEqual(
      [widths(PANELS.needs), widths(PANELS.split)],
      [
        ['30', '30'],
        ['70', '70'],
      ],
    );
    await fire(() => h.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })));
    assert.deepEqual(
      [widths(PANELS.needs), widths(PANELS.split)],
      [
        ['', null],
        ['70', '70'],
      ],
    );
  });

  it('keeps the kept width when a nudge has no room in the window', async () => {
    setWidth(PANELS.desk, 300);
    const { h } = await handle(PANELS.desk, 300, 220); // a narrow window: drawn at its floor
    assert.equal(h.getAttribute('aria-valuenow'), '220');
    await key(h, 'ArrowLeft'); // narrower than its floor: nothing moves
    await key(h, 'ArrowRight'); // wider than the room: nothing moves
    assert.deepEqual(widths(PANELS.desk), ['300px', '300']);
  });

  it('keeps nothing when the window moved the column under the pointer', async () => {
    setWidth(PANELS.desk, 280);
    const { h, room } = await handle(PANELS.desk, 300);
    await pointer(h, 'pointerdown', 280);
    room(250);
    await pointer(h, 'pointermove', 281);
    await pointer(h, 'lostpointercapture', 281);
    assert.deepEqual(widths(PANELS.desk), ['280px', '280']);
  });

  it('puts the kept width back when it goes mid-drag', async () => {
    setWidth(PANELS.desk, 280);
    const { h, unmount } = await handle(PANELS.desk, 300);
    await pointer(h, 'pointerdown', 280);
    await pointer(h, 'pointermove', 400);
    await unmount();
    assert.deepEqual(widths(PANELS.desk), ['280px', '280']);
  });
});
