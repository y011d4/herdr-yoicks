/**
 * shared/SideDrawer.tsx — a phone's two drawers, where a PC has its columns: the Desks' from the left (desk/DeskDrawer.tsx), the
 * topics' and pages' from the right (topics/Topics.tsx's TopicSheet), each on its history entry (app/sheet.ts). A finger going
 * right over a Desk pulls the left one out, one going left the right one; the other way over an open one pushes it back.
 *
 * Nothing is drawn while the finger moves, as a slow phone would stop at it. A closed drawer is in the page all the same, laid out
 * past the screen's edge (inert) once the app has started, or as the first finger touches; what it shows is drawn anew behind
 * (React's deferred renders, in slices). The finger moves it by its transform, and the dimmed screen by its opacity, alone: no
 * State or history with it. Only as it lifts, FAR enough, is the drawer open or closed, style.css sliding it the rest of the way.
 */
import { CloseButton } from '@mantine/core';
import { useFocusReturn, useFocusTrap } from '@mantine/hooks';
import { Fragment, type ReactNode, useDeferredValue, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { type historySheet, useSheetEscape } from '../app/sheet.ts';

/** Left to the system at each edge of the screen (px): where its Back starts. */
const EDGE = 32;
/** Under this (px) a touch is still a tap; past it, a pull if it went twice as far across as up or down, else a scroll. */
const SLOP = 10;
/** Let go this far across (px), the drawer goes on to where the finger took it; before that, back. */
const FAR = 80;
/** For who asks for less motion nothing moves: it opens or closes at once, as the finger lifts. */
const still = (): boolean => matchMedia('(prefers-reduced-motion: reduce)').matches;
/** How long one slides (ms; style.css's .side-drawer). */
const slide = (): number => (still() ? 0 : 200);
/** Before this (ms) a new one draws nothing unless a finger comes: the app is starting, or a Desk's chat coming. */
const START = 2000;

type Side = 'left' | 'right';
/** The drawers in the page, which a finger may pull. */
const drawers: Partial<Record<Side, { root: HTMLElement; draw: () => void; open?: () => void; close: () => void }>> =
  {};

/** A drawer at `side`, open while `sheet` is; `open` opens it for a finger (none: it can't be pulled out now).
 *  Open, it carries `hook` (and is a dialog: keys look for one). Its content starts over once it has closed (`reset`: what the
 *  caller keeps of it), scrolled to its top.
 *
 *  Both close alike, by the sheet's own `close`: ✕ at the top right, over the first line of what is in it (DRAWER_TOP in
 *  shared/Column.tsx keeps its end free), the swipe back, a tap outside, Escape and Back; the focus then goes back to what had
 *  it, unless the close was told not to (an Ask's, into the composer). */
export function SideDrawer({
  side,
  sheet,
  open: pullOut,
  label,
  hook,
  className,
  reset,
  children,
}: {
  side: Side;
  sheet: ReturnType<typeof historySheet>;
  open?: () => void;
  label: string;
  hook: `data-${string}`;
  className: string;
  reset?: () => void;
  children: ReactNode;
}) {
  const open = !!useSyncExternalStore(sheet.subscribe, sheet.get);
  const { close } = sheet;
  const root = useRef<HTMLDivElement>(null);
  const [drawn, setDrawn] = useState(0); // how many times its content was drawn from the start; 0: not yet
  const draw = (): void => setDrawn((n) => n || 1);
  // open, and slid in: `inert` changes the style of all in it, a stop just as it starts to slide
  const [live, setLive] = useState(false);
  const used = useRef(false); // since it was last drawn from the start
  useEffect(() => {
    if (open) {
      used.current = true;
      const t = setTimeout(setLive, slide(), true);
      return () => clearTimeout(t);
    }
    if (!used.current) {
      const t = setTimeout(draw, START);
      return () => clearTimeout(t);
    }
    const t = setTimeout(() => {
      used.current = false;
      setLive(false);
      reset?.();
      setDrawn((n) => (n || 1) + 1);
    }, slide());
    return () => clearTimeout(t);
  }, [open]);
  useEffect(() => {
    drawers[side] = { root: root.current!, draw, open: pullOut, close };
    return () => {
      delete drawers[side];
    };
  });
  useSheetEscape(open ? close : null);
  useFocusReturn({ opened: open, shouldReturnFocus: sheet.givesFocus() });
  const trap = useFocusTrap(open && live);
  const content = useDeferredValue(drawn || open ? <Fragment key={drawn || 1}>{children}</Fragment> : null);
  return (
    <div ref={root} className="side-drawer" data-side={side} data-open={open || undefined}>
      {/* (not a button's second tap, on the drawer coming in) */}
      {/* biome-ignore lint/a11y/noStaticElementInteractions lint/a11y/useKeyWithClickEvents: a key has Escape */}
      <div className="side-dim" onClick={() => live && close()} />
      <section
        ref={trap}
        aria-label={label}
        tabIndex={-1}
        inert={!live}
        className={`side-panel ${className}`}
        {...(open && { role: 'dialog', 'aria-modal': true, [hook]: '' })}
      >
        {/* where the focus starts: not on a control (its ring would show), nor on a row (its menu would seem to wait) */}
        <div className="absolute size-0 outline-none" tabIndex={-1} data-autofocus />
        <CloseButton
          id={`btn-${hook.slice(5)}-close`}
          aria-label="Close"
          size="xl"
          iconSize={18}
          className="absolute right-2 z-2 mt-1 text-(--color-text-dim) hover:text-(--color-text)"
          onClick={() => close()}
        />
        {content}
      </section>
    </div>
  );
}

let from: { x: number; y: number } | null = null; // where the finger went down, while it may still pull
let pulled: HTMLElement | null = null; // the drawer it pulls,
let way = 0; // the way it went to (1: right, -1: left),
let opening = false; // whether that is out,
let far = 0; // and how far it is that way (px)

const scrollsAcross = (el: Element | null): boolean =>
  !!el &&
  ((el.scrollWidth > el.clientWidth && /auto|scroll/.test(getComputedStyle(el).overflowX)) ||
    scrollsAcross(el.parentElement));

/** The drawer a finger on `el` pulls as it goes `way`, if any: not from a field, a question's answers or what scrolls sideways
 *  itself, nor with the keyboard up, the page zoomed or words selected. */
function pullable(el: Element): typeof pulled {
  const over = el.closest<HTMLElement>('.side-drawer[data-open]');
  opening = !over; // (from one still on its way out too)
  const d = drawers[opening === way > 0 ? 'left' : 'right'];
  return d &&
    (over ? over === d.root : d.open && el.closest('#topbar, #screen, .side-drawer')) &&
    !document.documentElement.hasAttribute('data-keyboard') &&
    (window.visualViewport?.scale ?? 1) < 1.01 &&
    getSelection()!.isCollapsed &&
    !el.closest('input, textarea, select, .chat-prompt, .ask-opt') &&
    !scrollsAcross(el)
    ? d.root
    : null;
}

/** The finger has let go (`ok`), or lost the touch: the drawer slides on, or back. */
function settle(ok: boolean): void {
  from = null;
  const root = pulled;
  pulled = null;
  if (!root) return;
  const d = Object.values(drawers).find((x) => x.root === root); // (none: gone with its Desk)
  if (d && ok && far >= FAR) {
    if (opening) {
      (document.activeElement as HTMLElement | null)?.blur(); // a field would have the focus back as it closes, and the keyboard
      d.open?.();
    } else d.close();
  }
  delete root.dataset.pull;
  for (const e of root.children) (e as HTMLElement).style.cssText = '';
}
const lift = (): void => settle(true);
const lose = (): void => settle(false);

addEventListener(
  'touchstart',
  (e) => {
    lose(); // a second finger
    if (e.touches.length !== 1) return;
    const { clientX: x, clientY: y } = e.touches[0];
    if (x < EDGE || x > innerWidth - EDGE) return;
    from = { x, y };
    for (const d of Object.values(drawers)) d.draw();
    // on what it touched: gone from the page meanwhile (a chat drawn anew), that still hears it lift, the window no more
    e.target!.addEventListener('touchend', lift, { once: true });
    e.target!.addEventListener('touchcancel', lose, { once: true });
  },
  { passive: true },
);
addEventListener(
  'touchmove',
  (e) => {
    if (!from) return;
    const t = e.touches[0];
    const dx = t.clientX - from.x;
    if (!pulled) {
      const dy = t.clientY - from.y;
      if (Math.hypot(dx, dy) < SLOP) return;
      way = Math.sign(dx);
      // (defaultPrevented: a row's long press has it, its sheet on show)
      pulled = Math.abs(dx) >= 2 * Math.abs(dy) && !e.defaultPrevented ? pullable(e.target as Element) : null;
      if (!pulled) {
        from = null;
        return;
      }
    }
    // the browser's no more: it would leave a fling going, which takes the next tap to stop
    if (e.cancelable) e.preventDefault();
    far = Math.max(0, dx * way);
    if (still()) return;
    const [dim, panel] = pulled.children as unknown as HTMLElement[];
    const width = panel.offsetWidth;
    const out = Math.min(width, opening ? far : Math.max(0, width - far)); // px of it on the screen
    pulled.dataset.pull = '';
    panel.style.transform = `translateX(${(width - out) * (opening ? -way : way)}px)`;
    dim.style.opacity = `${(0.55 * out) / width}`;
  },
  { passive: false },
);
addEventListener('resize', lose); // the phone was turned
