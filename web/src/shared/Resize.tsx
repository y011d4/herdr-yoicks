/**
 * shared/Resize.tsx — a PC's handle on the inner edge of a side column, the Desk's (desk/Sidebar.tsx) and the right pane, its
 * topics (topics/Topics.tsx's TopicsPane): dragged (a mouse, a pen) or, focused, ←/→, it sets the column's width; a double
 * click puts its default back. The width is this browser's (localStorage), every Desk's, and goes on the root as a CSS
 * variable (--desk-pref, --topics-pref), which style.css's PC block clamps against the window, the chat keeping its
 * room: a window resized needs no script, and a drag re-renders nothing. The kept ones are set as this module loads,
 * before the columns are drawn.
 *
 * PANELS.split is a height instead: between the right pane's topics and its pages, ↑/↓, the topics' share in % (--topics-share,
 * which the two lists' own classes read). A list shorter than its share leaves the rest to the other, so while both fit
 * the handle moves nothing. PANELS.needs is the same in the Desk's column (desk/DeskPanel.tsx), between what needs the user
 * and the agents, under the Desk's name (--needs-share, style.css's PC block).
 */
import { type KeyboardEvent, type PointerEvent, useLayoutEffect, useRef } from 'react';

export interface Panel {
  id: string; // the column's element
  key: string; // localStorage
  prop: string; // the root's CSS variable, which style.css reads
  min: number; // px, as style.css's
  max: number;
  y?: true; // the upper part of its parent: its height, in % of the parent's
  grow: 1 | -1; // which way the handle moves to widen it: the Desk's right edge →, the right pane's left edge ←
  label: string;
}

export const PANELS = {
  desk: {
    id: 'desk-panel',
    key: 'herdr_desk_w',
    prop: '--desk-pref',
    min: 220,
    max: 560,
    grow: 1,
    label: "Resize the Desk's column",
  },
  // under the right pane's earlier key, so a width kept there carries over
  topics: {
    id: 'topics-pane',
    key: 'herdr_thread_w',
    prop: '--topics-pref',
    min: 280,
    max: 560,
    grow: -1,
    label: 'Resize the topics',
  },
  split: {
    id: 'topics-list',
    key: 'herdr_topics_h',
    prop: '--topics-share',
    min: 20,
    max: 80,
    y: true,
    grow: 1,
    label: 'Resize the topics over the pages',
  },
  needs: {
    id: 'desk-needs',
    key: 'herdr_needs_h',
    prop: '--needs-share',
    min: 20,
    max: 80,
    y: true,
    grow: 1,
    label: 'Resize what needs you over the agents',
  },
} satisfies Record<string, Panel>;

export const STEP = 16; // px, an arrow key's

export const clampWidth = (p: Panel, w: number): number => Math.round(Math.min(p.max, Math.max(p.min, w)));

const show = (p: Panel, w: number): void =>
  document.documentElement.style.setProperty(p.prop, `${clampWidth(p, w)}${p.y ? '' : 'px'}`);

/** Sets column p's width (clamped) and keeps it in this browser; null: its default again. */
export function setWidth(p: Panel, w: number | null): void {
  if (w === null) document.documentElement.style.removeProperty(p.prop);
  else show(p, w);
  try {
    if (w === null) localStorage.removeItem(p.key);
    else localStorage.setItem(p.key, String(clampWidth(p, w)));
  } catch {
    /* this page's only */
  }
}

/** The widths this browser kept, on the root. */
export function loadWidths(): void {
  for (const p of Object.values(PANELS)) {
    let w = NaN;
    try {
      w = parseFloat(localStorage.getItem(p.key) ?? '');
    } catch {
      /* none */
    }
    if (Number.isFinite(w)) show(p, w);
  }
}
loadWidths();

const rect = (el?: HTMLElement | null): DOMRect | undefined => el?.getBoundingClientRect();
/** The px in one of p's units: 1, or a hundredth of the height the two lists share, from the first one's top to their parent's
 *  end (over them in the Desk's column is its name). */
const unit = (p: Panel): number => {
  const el = document.getElementById(p.id);
  return ((p.y && el && rect(el.parentElement)!.bottom - rect(el)!.top) || 100) / 100;
};
// the column as drawn (style.css may have narrowed it for the window)
const width = (p: Panel): number => (rect(document.getElementById(p.id))?.[p.y ? 'height' : 'width'] ?? 0) / unit(p);

const restore = (p: Panel, v: string): void => {
  if (v) document.documentElement.style.setProperty(p.prop, v);
  else document.documentElement.style.removeProperty(p.prop);
};

/** After column p was shown at a new width: the variable as it was (`before`) again, and the new width kept, as drawn, only
 *  where that one draws it otherwise now: a click, a drag back where it began, a nudge the window has no room for, or a
 *  column the layout moved under the pointer keep nothing. */
function settle(p: Panel, before: string): void {
  const w = width(p);
  restore(p, before);
  if (Math.round(width(p)) !== Math.round(w)) setWidth(p, w);
}

/** Column p's handle, on its inner edge: `className` places it there. */
export function ResizeHandle({ panel: p, className }: { panel: Panel; className: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const drag = useRef<{ id: number; at: number; w: number; before: string } | null>(null);
  // within its limits: a list with little in it is less than its least share
  const sync = (): void => ref.current?.setAttribute('aria-valuenow', String(clampWidth(p, width(p))));
  const at = (e: PointerEvent): number => (p.y ? e.clientY : e.clientX);
  // its value follows the column, whatever resizes it (the handle, the window)
  useLayoutEffect(() => {
    const el = document.getElementById(p.id);
    sync();
    const seen = new ResizeObserver(sync);
    if (el) seen.observe(el);
    if (p.y && el?.parentElement) seen.observe(el.parentElement); // a share of its height
    return () => {
      seen.disconnect();
      // gone mid-drag (its pane folded): what was kept
      if (drag.current) restore(p, drag.current.before);
      drag.current = null;
    };
  }, [p]);
  return (
    // biome-ignore lint/a11y/useSemanticElements: a focusable splitter, which an hr (a thematic break) isn't
    <div
      ref={ref}
      // biome-ignore lint/a11y/useAriaPropsForRole: aria-valuenow is sync()'s (a drag re-renders nothing)
      role="separator"
      aria-orientation={p.y ? 'horizontal' : 'vertical'}
      aria-label={p.label}
      aria-controls={p.id}
      aria-valuemin={p.min}
      aria-valuemax={p.max}
      tabIndex={0}
      data-resize={p.id}
      title="Drag to resize, double-click to reset"
      className={`${className} absolute z-10 touch-none outline-none after:absolute ${
        p.y
          ? 'inset-x-0 h-2 cursor-row-resize after:inset-x-0 after:top-[3px] after:h-0.5'
          : 'inset-y-0 w-2 cursor-col-resize after:inset-y-0 after:left-[3px] after:w-0.5'
      } hover:after:bg-(--color-accent) focus-visible:after:bg-(--color-accent) data-drag:after:bg-(--color-accent)`}
      onPointerDown={(e: PointerEvent<HTMLDivElement>) => {
        if (e.button !== 0 || drag.current) return; // one pointer drags it
        e.preventDefault(); // no text selected on the way
        e.currentTarget.setPointerCapture(e.pointerId);
        e.currentTarget.dataset.drag = '';
        drag.current = {
          id: e.pointerId,
          at: at(e),
          w: width(p),
          before: document.documentElement.style.getPropertyValue(p.prop),
        };
      }}
      onPointerMove={(e: PointerEvent<HTMLDivElement>) => {
        const d = drag.current;
        if (d?.id !== e.pointerId) return;
        show(p, d.w + (p.grow * (at(e) - d.at)) / unit(p));
      }}
      onLostPointerCapture={(e: PointerEvent<HTMLDivElement>) => {
        // after a pointerup or a pointercancel
        const d = drag.current;
        if (d?.id !== e.pointerId) return;
        drag.current = null;
        delete e.currentTarget.dataset.drag;
        settle(p, d.before);
      }}
      onDoubleClick={() => setWidth(p, null)}
      onKeyDown={(e: KeyboardEvent) => {
        const [on, back] = p.y ? ['ArrowDown', 'ArrowUp'] : ['ArrowRight', 'ArrowLeft'];
        const dir = e.key === on ? 1 : e.key === back ? -1 : 0;
        if (!dir || drag.current) return; // not while it drags
        e.preventDefault();
        const from = width(p),
          before = document.documentElement.style.getPropertyValue(p.prop);
        show(p, from + dir * p.grow * Math.max(1, STEP / unit(p))); // 1 at least: it is kept as a whole number
        settle(p, before);
        sync();
      }}
    />
  );
}
