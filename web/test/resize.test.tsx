// @vitest-environment happy-dom
// ui/Resize.tsx, a PC's handles on the Desk's column and a thread: the width clamped to its column's limits, kept in
// localStorage and on the root's CSS variable (null: the default again), ←/→ on a focused handle, a double click.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, it } from 'vitest';
import assert from 'node:assert/strict';
import { clampWidth, loadWidths, PANELS, ResizeHandle, setWidth, STEP, type Panel } from '../src/ui/Resize.tsx';
import { fire, render } from './render.ts';

const root = document.documentElement.style;
const pref = (p: Panel): string => root.getPropertyValue(p.prop);

afterEach(() => {
  for (const p of Object.values(PANELS)) setWidth(p, null);
  document.body.replaceChildren();
});

describe('resizable columns', () => {
  it('clamps a width to its column’s limits, whole pixels', () => {
    assert.equal(clampWidth(PANELS.desk, 100), 220);
    assert.equal(clampWidth(PANELS.desk, 9999), 560);
    assert.equal(clampWidth(PANELS.desk, 333.6), 334);
    assert.equal(clampWidth(PANELS.thread, 0), 320);
    assert.equal(clampWidth(PANELS.thread, 800), 720);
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
    localStorage.setItem('herdr_thread_w', 'wide');
    loadWidths();
    assert.equal(pref(PANELS.desk), '220px');
    assert.equal(pref(PANELS.thread), '');
  });

  it('resizes with the arrow keys the way its edge moves, keeps it, and resets on a double click', async () => {
    // a fake layout: each column as wide as its variable says, else its default
    const column = (p: Panel, def: number): HTMLElement => {
      const el = document.body.appendChild(document.createElement('div'));
      el.id = p.id;
      el.getBoundingClientRect = () => ({ width: parseFloat(pref(p)) || def }) as DOMRect;
      return el;
    };
    column(PANELS.desk, 300);
    column(PANELS.thread, 440);
    const { container } = await render(<><ResizeHandle panel={PANELS.desk} className="" /><ResizeHandle panel={PANELS.thread} className="" /></>);
    const [desk, thread] = container.querySelectorAll<HTMLElement>('[role="separator"]');
    assert.deepEqual(['aria-orientation', 'aria-controls', 'aria-valuemin', 'aria-valuemax', 'aria-valuenow', 'tabindex'].map((a) => desk.getAttribute(a)),
      ['vertical', 'desk-panel', '220', '560', '300', '0']);
    const key = (el: HTMLElement, k: string) => fire(() => el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true })));

    await key(desk, 'ArrowRight'); // the Desk's right edge: → widens it
    assert.equal(pref(PANELS.desk), `${300 + STEP}px`);
    assert.equal(localStorage.getItem('herdr_desk_w'), String(300 + STEP));
    assert.equal(desk.getAttribute('aria-valuenow'), String(300 + STEP));
    await key(thread, 'ArrowLeft'); // the thread's left edge: ← widens it
    assert.equal(pref(PANELS.thread), `${440 + STEP}px`);
    await key(thread, 'ArrowRight');
    await key(thread, 'ArrowRight');
    assert.equal(localStorage.getItem('herdr_thread_w'), String(440 - STEP));
    await key(desk, 'Enter'); // only the arrows
    assert.equal(pref(PANELS.desk), `${300 + STEP}px`);

    await fire(() => desk.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })));
    assert.equal(pref(PANELS.desk), '');
    assert.equal(localStorage.getItem('herdr_desk_w'), null);
  });

  it("has style.css's limits: its floors and its defaults", () => {
    const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../style.css'), 'utf8');
    assert.match(css, /--desk-w: max\(220px, min\(var\(--desk-pref, 300px\)/);
    assert.match(css, /--thread-w: max\(320px, min\(var\(--thread-pref, 440px\)/);
    assert.equal(PANELS.desk.min, 220);
    assert.equal(PANELS.thread.min, 320);
  });
});
