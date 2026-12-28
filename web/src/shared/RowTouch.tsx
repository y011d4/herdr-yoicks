/**
 * shared/RowTouch.tsx — a row of a Desk's column under a finger (a touch screen's): its long press and its swipes
 * (useRowTouch, over swipe.ts's pure reading of the finger), and the sheet a long press opens (RowSheet): the row's
 * menu's actions (RowAction), from the screen's bottom. A to-do item (todos/Todos.tsx) and an agent's row (desk/AgentRow.tsx's
 * AgentRow) have them; a tap on either still opens its menu.
 */
import { Drawer, Text, UnstyledButton } from '@mantine/core';
import {
  Fragment,
  type ReactNode,
  type TouchEvent as ReactTouchEvent,
  type RefObject,
  type SyntheticEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';
import { useSheetEscape } from '../app/sheet.ts';
import { type Gesture, gesture, LONG_PRESS, type Point, swipeEnd } from './swipe.ts';

/** One of a row's actions, as its menu and its sheet show them: `away`, it takes the focus elsewhere (Ask: the composer);
 *  `color`, its words' (Stop's); `current`, it is what is on show (a sheet's: marked, CURRENT); `open`, whether the rows it opens are out (the sheet stays). With `panel` (a to-do item's Snooze…: its choices), picking it opens that right under it,
 *  in the menu or the sheet as it is (`menu` true in the menu: its items are Menu.Items), and picking it again closes it,
 *  in place of `run`. */
export interface RowAction {
  action: string;
  label: ReactNode;
  icon?: ReactNode;
  sub?: string;
  disabled?: boolean;
  away?: boolean;
  color?: string;
  current?: boolean;
  open?: boolean;
  run?: () => void;
  panel?: (menu: boolean) => ReactNode;
}

/** A list's row of what is on show, by its aria-current: brighter, a bar at its left edge. */
export const CURRENT = `relative aria-[current=true]:bg-(--color-surface-2)
  aria-[current=true]:before:absolute aria-[current=true]:before:inset-y-1.5 aria-[current=true]:before:left-0 aria-[current=true]:before:w-[3px]
  aria-[current=true]:before:rounded-r-[3px] aria-[current=true]:before:bg-(--color-accent) aria-[current=true]:before:content-['']`;

/** Which of a row's actions has its panel out (RowAction's `panel`, one at a time; none again as the menu or sheet closes,
 *  which unmounts it), and the pick of an action: its panel in or out, else `run` (after `before`). */
export function usePanel(): [string | undefined, (a: RowAction, before: () => void) => void] {
  const [out, setOut] = useState<string>();
  return [
    out,
    (a, before) => {
      if (a.panel) setOut(out === a.action ? undefined : a.action);
      else {
        before();
        a.run?.();
      }
    },
  ];
}

/** The mark at the end of an action with a panel: whether it is out. */
export const panelMark = (out: boolean): ReactNode => (
  <span className="text-(--color-text-dim)" aria-hidden="true">
    {out ? '▾' : '›'}
  </span>
);

const at = (t: { clientX: number; clientY: number }, ms: number): Point => ({ x: t.clientX, y: t.clientY, t: ms });

// A finger on a row: a long press calls `press` (its sheet); with `swipe`, a swipe right past swipe.ts's DONE_AT of its
// width calls `swipe.done` (a to-do item's; an agent's row has none: it doesn't go right), a swipe left uncovers the
// actions under it (`acts`: they stay out until a tap anywhere puts them away); without, a move across is the list's, as
// a vertical one always is, and a still tap is its click (its menu). The face (`swipe.face`: the row itself) follows the finger by its style alone, never drawn anew while the
// finger is down: a row replaced under it would lose the touch's end, and the tap after it with it. That end is cancelled
// after a press or a swipe (no click follows it: the sheet now under the finger would take it). Nothing waits for a click
// that may never come. `ref` is the element the handlers go on (the row's wrap, holding what a swipe uncovers: its
// data-swipe, right or left, and data-armed, past DONE_AT).
export function useRowTouch({
  press,
  swipe,
}: {
  press: () => void;
  swipe?: { face: RefObject<HTMLElement | null>; done?: () => void };
}) {
  const wrap = useRef<HTMLElement | null>(null);
  const acts = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false); // its actions out
  const touch = useRef<{
    from: Point;
    at: Point;
    g: Gesture;
    base: number;
    timer: ReturnType<typeof setTimeout>;
  } | null>(null);
  const off = useRef(0); // where the face is, px across (right positive)
  const width = (): number => wrap.current?.offsetWidth ?? 0;
  const actsWidth = (): number => acts.current?.offsetWidth ?? 0;

  /** The face `to` px across, sliding there or (`slide` false) under the finger. */
  const place = (to: number, slide: boolean): void => {
    off.current = to;
    const w = wrap.current,
      f = swipe?.face.current;
    if (!w || !f) return;
    f.style.transition = slide ? 'transform 150ms ease-out' : 'none';
    f.style.transform = to ? `translateX(${to}px)` : '';
    if (to) w.dataset.swipe = to > 0 ? 'right' : 'left';
    else
      setTimeout(() => {
        if (!off.current && !touch.current) delete w.dataset.swipe;
      }, 200); // what it uncovered, once covered again
    w.toggleAttribute('data-armed', swipeEnd(to, width()) === 'done');
  };
  const shut = (): void => {
    place(0, true);
    setOpen(false);
  };
  // across, from where the touch began: left as far as its actions, right as far as its width
  const move = (dx: number): void => {
    const to = touch.current!.base + dx;
    if (to < 0 && wrap.current) wrap.current.dataset.swipe = 'left'; // shown, to be measured
    place(to < 0 ? Math.max(to, -actsWidth()) : Math.min(to, swipe!.done ? width() : 0), false);
  };
  const step = (p: Point): void => {
    const s = touch.current;
    if (!s) return;
    const was = s.g;
    const g = gesture(was, s.from, p);
    s.g = g === 'swipe' && !swipe ? 'scroll' : g; // no swipes: the list's
    s.at = p;
    if (s.g !== 'still') clearTimeout(s.timer);
    if (s.g === 'swipe') move(p.x - s.from.x);
    if (s.g === 'press' && was !== 'press') {
      if (s.base) shut();
      press();
    }
  };
  const cancel = (): void => {
    const s = touch.current;
    if (!s) return;
    touch.current = null;
    clearTimeout(s.timer);
    if (s.g === 'swipe') place(s.base, true);
  };
  useEffect(() => () => clearTimeout(touch.current?.timer), []);
  // out, they go at a tap anywhere else
  useEffect(() => {
    if (!open) return;
    const away = (e: Event): void => {
      if (!wrap.current?.contains(e.target as Node)) shut();
    };
    addEventListener('pointerdown', away, true);
    return () => removeEventListener('pointerdown', away, true);
  }, [open]);
  // Its moves, on the element itself (React's touchmove is passive): once a swipe's or a press's, cancelled, so the
  // browser starts no scroll, nor the fling a fast swipe would leave going: Chrome takes the next tap to stop a fling,
  // and a Dismiss tapped right after the swipe that uncovered it would do nothing.
  const moved = useRef(step);
  moved.current = step;
  const [own] = useState(() => (e: TouchEvent): void => {
    if (e.touches.length !== 1) return;
    moved.current(at(e.touches[0], e.timeStamp));
    const g = touch.current?.g;
    if (e.cancelable && (g === 'swipe' || g === 'press')) e.preventDefault();
  });
  // a ref a Menu.Target may merge (called with null as the element goes, no cleanup of its own): gone (a to-do item's row is
  // its line with Undo now), it starts afresh if that comes back, no actions out, no offset
  const ref = useCallback(
    (el: HTMLElement | null) => {
      if (wrap.current === el) return;
      if (wrap.current) {
        wrap.current.removeEventListener('touchmove', own);
        off.current = 0;
        setOpen(false);
      }
      wrap.current = el;
      el?.addEventListener('touchmove', own, { passive: false });
    },
    [own],
  );
  const handlers = {
    onTouchStart: (e: ReactTouchEvent): void => {
      cancel(); // a second finger: neither is a gesture
      if (e.touches.length !== 1 || acts.current?.contains(e.target as Node)) return;
      const p = at(e.touches[0], e.timeStamp);
      const s = {
        from: p,
        at: p,
        g: 'still' as Gesture,
        base: off.current,
        timer: setTimeout(() => {
          if (touch.current === s) step({ ...s.at, t: s.from.t + LONG_PRESS });
        }, LONG_PRESS),
      };
      touch.current = s;
    },
    onTouchEnd: (e: ReactTouchEvent): void => {
      const s = touch.current;
      if (!s || e.touches.length) return;
      const lift = e.changedTouches[0];
      step(lift ? at(lift, e.timeStamp) : { ...s.at, t: e.timeStamp }); // a press its timer was late for, too
      touch.current = null;
      clearTimeout(s.timer);
      if (s.g === 'press') e.preventDefault();
      else if (s.g === 'swipe') {
        e.preventDefault();
        const end = swipeEnd(off.current, width());
        if (end === 'done') {
          off.current = 0;
          setOpen(false);
          swipe!.done!();
        } // its row is its line with Undo now
        else if (end === 'open') {
          place(-actsWidth(), true);
          setOpen(true);
        } else shut();
      } else if (s.g === 'still' && s.base) {
        e.preventDefault();
        shut();
      } // a tap on it, its actions out: they go, no menu
    },
    onTouchCancel: cancel,
    onContextMenu: (e: SyntheticEvent): void => {
      if (touch.current) e.preventDefault();
    }, // the touch screen's own long-press menu
  };
  return { ref, acts, shut, handlers };
}

// the sheet's own content, in place of Mantine's scroll area (100vh tall): as tall as its actions
const Plain = ({ children }: { children?: ReactNode }) => <>{children}</>;

// A row's sheet (a long press's; a to-do item's swipe's More): its menu's actions (`groups`) from the screen's bottom, over
// the list and the screen dimmed, `title` over them (the item's text, the agent's name and status; not a text: drawn as it
// is, a phone's topics' tabs, what the other one shows as `children`), then `note` in full (a
// to-do item's, which its row cuts at two lines); `hook` its data-* attribute. Cancel, a tap on the dimmed screen or Escape closes it (Mantine's: data-modal-backdrop keeps a drawer under
// it, desk/DeskDrawer.tsx's or an agent's, from closing on the same Escape; a dialog over it and what has an Escape of its own
// in it take theirs, which Mantine's own would close it on too), as an action does, the focus then back on the
// row (`close`'s true) unless the action took it (an Ask: the composer). An action with a panel opens it under itself, in
// the sheet (usePanel).
export function RowSheet({
  title,
  note,
  label,
  hook,
  groups,
  children,
  close,
}: {
  title: ReactNode;
  note?: string | null;
  label: string;
  hook: Record<`data-${string}`, string>;
  groups: RowAction[][];
  children?: ReactNode;
  close: (focus: boolean) => void;
}) {
  const [out, pick] = usePanel();
  const now = useRef(close);
  now.current = close;
  // (a Modal's root stays in the page once it has closed, its content not)
  useSheetEscape(
    useCallback(() => now.current(true), []),
    '.mantine-Modal-content, [role="menu"]',
  );
  return (
    <Drawer.Root
      opened
      closeOnEscape={false}
      onClose={() => close(true)}
      position="bottom"
      lockScroll={false}
      returnFocus={false}
      scrollAreaComponent={Plain}
      classNames={{ root: 'row-sheet', content: 'row-sheet-content' }}
    >
      <Drawer.Overlay color="#000" backgroundOpacity={0.55} data-modal-backdrop />
      <Drawer.Content aria-label={label} {...hook}>
        {/* where the focus starts: not an action (its ring would show) */}
        {typeof title === 'string' ? (
          <Text
            fz={13}
            c="dimmed"
            truncate
            px={16}
            pt={14}
            pb={6}
            tabIndex={-1}
            data-autofocus
            className="outline-none"
          >
            {title}
          </Text>
        ) : (
          title
        )}
        {note && (
          <Text fz={12} c="dimmed" px={16} pb={6} className="wrap-anywhere" data-sheet-note="">
            {note}
          </Text>
        )}
        {groups.map((g, i) => (
          <Fragment key={g[0].action}>
            {i > 0 && <div className="my-1 border-t border-(--color-border)" />}
            {g.map((a) => (
              <Fragment key={a.action}>
                <UnstyledButton
                  data-action={a.action}
                  disabled={a.disabled}
                  onClick={() => pick(a, () => a.open === undefined && close(!a.away))}
                  c={a.color}
                  aria-expanded={a.panel ? out === a.action : a.open}
                  aria-current={a.current}
                  className={`${CURRENT} flex min-h-12 w-full items-center gap-3 px-4 text-left text-[16px] hover:bg-(--color-border) active:bg-(--color-border) disabled:cursor-not-allowed disabled:opacity-50`}
                >
                  {a.icon}
                  <span className="min-w-0 flex-1">
                    <span className="block truncate">{a.label}</span>
                    {a.sub && (
                      <Text fz={12} c="dimmed" lineClamp={2} className="wrap-anywhere">
                        {a.sub}
                      </Text>
                    )}
                  </span>
                  {a.panel && panelMark(out === a.action)}
                </UnstyledButton>
                {out === a.action && <div className="px-4 pb-2">{a.panel!(false)}</div>}
              </Fragment>
            ))}
          </Fragment>
        ))}
        {children}
        {/* in reach however long the sheet is: what is over it scrolls under it */}
        <div className="sticky bottom-0 mt-auto bg-(--color-surface) pt-1 pb-[calc(var(--safe-bottom)+8px)]">
          <UnstyledButton
            data-action="sheet-cancel"
            onClick={() => close(true)}
            className="flex min-h-12 w-full items-center justify-center text-[16px] text-(--color-text-dim) hover:bg-(--color-border) active:bg-(--color-border)"
          >
            Cancel
          </UnstyledButton>
        </div>
      </Drawer.Content>
    </Drawer.Root>
  );
}

/** The focus went with what it was on (○, a menu's item, a preset, Undo, a sheet's action: each gone as its row changed). */
export const focusLost = (): boolean =>
  !document.activeElement || document.activeElement === document.body || !document.activeElement.isConnected;

/** A row's sheet (RowSheet): whether it is open, `show`, and `close` (the focus back on `row`, `focus` true, unless what was
 *  picked took it). */
export function useRowSheet(row: RefObject<HTMLElement | null>) {
  const [open, setOpen] = useState(false);
  const close = (focus: boolean): void => {
    setOpen(false);
    if (focus)
      setTimeout(() => {
        if (focusLost()) row.current?.focus({ preventScroll: true });
      });
  };
  return { open, show: () => setOpen(true), close };
}
