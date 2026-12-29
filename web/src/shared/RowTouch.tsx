/**
 * shared/RowTouch.tsx — a row of a Desk's column under a finger (a touch screen's): its long press (useLongPress; a finger
 * that moves is the list's scroll, or nothing) and the sheet that opens (RowSheet): the row's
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

/** Under this (px) from where it went down a finger is still; past it, whichever way, the touch is the list's scroll. */
const SLOP = 10;
/** Held still this long (ms): a long press. */
export const LONG_PRESS = 500;

/** A finger on `row`, by these handlers of its: held still for LONG_PRESS it calls `press` (its sheet); moved before that,
 *  up, down or across, it does nothing to the row; a still tap is its click (its menu). A press's end is cancelled: no
 *  click follows it, which the sheet now under the finger would take. Nothing waits for a click that may never come. */
export function useLongPress(row: RefObject<HTMLElement | null>, press: () => void) {
  const touch = useRef<{
    x: number;
    y: number;
    t: number;
    is: 'still' | 'scroll' | 'press'; // decided once, then it stays
    timer: ReturnType<typeof setTimeout>;
  } | null>(null);
  const read = (p: { clientX: number; clientY: number }, t: number): void => {
    const s = touch.current;
    if (s?.is !== 'still') return;
    const moved = Math.hypot(p.clientX - s.x, p.clientY - s.y) >= SLOP;
    if (!moved && t - s.t < LONG_PRESS) return;
    s.is = moved ? 'scroll' : 'press'; // (a press at a move or the lift: its timer was late)
    clearTimeout(s.timer);
    if (s.is === 'press') press();
  };
  const cancel = (): void => {
    clearTimeout(touch.current?.timer);
    touch.current = null;
  };
  useEffect(() => cancel, []);
  // Its moves, on the element itself (React's touchmove is passive): once a press's, cancelled, so the list doesn't scroll
  // under the sheet. Added at each render, which does nothing where it is already: a to-do item's row is another element
  // once it is back from its line with Undo.
  const now = useRef(read);
  now.current = read;
  const [own] = useState(() => (e: TouchEvent): void => {
    if (e.touches.length === 1) now.current(e.touches[0], e.timeStamp);
    else cancel(); // a second finger, on another row maybe
    if (e.cancelable && touch.current?.is === 'press') e.preventDefault();
  });
  useEffect(() => row.current?.addEventListener('touchmove', own, { passive: false }));
  return {
    onTouchStart: (e: ReactTouchEvent): void => {
      cancel(); // a second finger: neither is a press
      if (e.touches.length !== 1) return;
      const { clientX, clientY } = e.touches[0];
      // (its time is up, whatever a sum of fractions rounds to)
      const timer = setTimeout(() => read({ clientX, clientY }, Infinity), LONG_PRESS);
      touch.current = { x: clientX, y: clientY, t: e.timeStamp, is: 'still', timer };
    },
    onTouchEnd: (e: ReactTouchEvent): void => {
      if (!e.touches.length) read(e.changedTouches[0], e.timeStamp);
      if (touch.current?.is === 'press') e.preventDefault();
      cancel();
    },
    onTouchCancel: cancel,
    onContextMenu: (e: SyntheticEvent): void => {
      if (touch.current) e.preventDefault();
    }, // the touch screen's own long-press menu
  };
}

// the sheet's own content, in place of Mantine's scroll area (100vh tall): as tall as its actions
const Plain = ({ children }: { children?: ReactNode }) => <>{children}</>;

// A row's sheet (a long press's): its menu's actions (`groups`) from the screen's bottom, over the list and the
// screen dimmed, `title` over them (the item's text, the agent's name and status; not a text: drawn as it is, a phone's
// topics' tabs, what the other one shows as `children`), then `note` in full (a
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
