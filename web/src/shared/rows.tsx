/**
 * shared/rows.tsx — what a row that is one target for its menu shares, an agent row (AgentRow.tsx) and a to-do
 * item (Todos.tsx) alike: its menu (useRowMenu, a page's row's too: pages/PageList.tsx; RowMenuItems), the row itself (ROW_TARGET, ROW_CLASS), its actions on its
 * first line (RowIcons, RowIcon), their icons, and Ask the orchestrator (askAction).
 */
import { ActionIcon, Menu, Text } from '@mantine/core';
import { Fragment, type KeyboardEvent, type MouseEvent, type ReactNode, useState } from 'react';
import { ROW_COLOR } from './Column.tsx';
import { panelMark, type RowAction, usePanel } from './RowTouch.tsx';

/** A row's actions (RowIcon each) at its first line's right end: with a mouse only, shown while the row (`group`) is
 *  hovered, focused from the keyboard or its menu open; as tall as a line of 14px text, so the row's height stays. */
export function RowIcons({ className, children }: { className: string; children: ReactNode }) {
  return (
    <span
      className={`hidden h-[1lh] items-center gap-1 text-[14px] mouse:flex mouse:invisible mouse:group-hover:visible mouse:group-focus-visible:visible
      mouse:group-has-focus-visible:visible mouse:group-data-expanded:visible ${className}`}
    >
      {children}
    </span>
  );
}

/** One of a row's actions on its first line (RowIcons): an icon as tall as the line. A mouse's only, so no touch area. */
export function RowIcon({
  label,
  title = label,
  children,
  ...rest
}: {
  label: string;
  title?: string;
  children: ReactNode;
  disabled?: boolean;
  onClick?: (e: MouseEvent) => void;
  'data-action': string;
}) {
  return (
    <ActionIcon
      variant="default"
      className="aspect-square h-full min-h-0 w-auto min-w-0"
      aria-label={label}
      title={title}
      {...rest}
    >
      {children}
    </ActionIcon>
  );
}

/** A small line icon (24 by 24, drawn as `size` px). */
export const icon = (paths: ReactNode, size = 16): ReactNode => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    {paths}
  </svg>
);
/** Ask the orchestrator: a speech bubble, as chat/Message.tsx's REPLY_ICON. */
export const BUBBLE = <path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z" />;
/** Mark done. */
export const CHECK = <path d="M20 6 9 17l-5-5" />;
/** More. */
export const DOTS = (
  <g fill="currentColor" stroke="none">
    <circle cx="5" cy="12" r="2" />
    <circle cx="12" cy="12" r="2" />
    <circle cx="19" cy="12" r="2" />
  </g>
);

/** A row's Ask the orchestrator (a to-do item's, an agent's, a page's): `run` puts its quote in the Desk's composer. `off`
 *  while the Desk's question is open: the composer is the question's then. */
export const askAction = (action: string, off: boolean | undefined, run: () => void): RowAction => ({
  action,
  label: 'Ask the orchestrator',
  sub: off ? 'Answer its question first' : undefined,
  disabled: off,
  away: true,
  run,
});

/** A row's menu items (`groups`, a divider between each part, as its sheet has them), 44px tall; `leave` first for one
 *  that takes the focus away (useRowMenu's). One with a panel opens it right under itself, the menu staying open. */
export function RowMenuItems({ groups, leave }: { groups: RowAction[][]; leave: () => void }) {
  const [out, pick] = usePanel();
  return groups.map((g, i) => (
    <Fragment key={g[0].action}>
      {i > 0 && <Menu.Divider />}
      {g.map((a) => (
        <Fragment key={a.action}>
          <Menu.Item
            {...ROW_ITEM}
            leftSection={a.icon}
            color={a.color}
            data-action={a.action}
            disabled={a.disabled}
            closeMenuOnClick={a.panel ? false : undefined}
            aria-expanded={a.panel ? out === a.action : undefined}
            rightSection={a.panel && panelMark(out === a.action)}
            onClick={() =>
              pick(a, () => {
                if (a.away) leave();
              })
            }
          >
            {a.label}
            {a.sub && (
              <Text fz={12} c="dimmed">
                {a.sub}
              </Text>
            )}
          </Menu.Item>
          {out === a.action && a.panel!(true)}
        </Fragment>
      ))}
    </Fragment>
  ));
}

/** A row's Menu (`useRowMenu`'s props) opens under it, at its end, and stays in the row's DOM (not a portal; fixed, so no
 *  scroll box clips it), so a drawer or popover the row sits in doesn't take a tap in the menu for one outside, and stays
 *  open over what the menu does. Closing, it puts the focus back on the row (Mantine's), but not after `leave()`: an item
 *  that takes the focus elsewhere (Ask the orchestrator: into the composer) calls it first, or Mantine would move it back to
 *  the row 10 ms on, and a phone's keyboard would close. */
const ROW_MENU = {
  position: 'bottom-end',
  offset: { mainAxis: 8, crossAxis: -8 }, // off the column's edge, where the row ends
  withinPortal: false,
  floatingStrategy: 'fixed',
  radius: 'md',
} as const;
export function useRowMenu() {
  const [back, setBack] = useState(true);
  return [{ ...ROW_MENU, returnFocus: back, onOpen: () => setBack(true) }, () => setBack(false)] as const;
}
/** The row itself (`ROW_TARGET`, `ROW_CLASS`, as wide as its column: Column.tsx): a button to assistive tech, focusable,
 *  Enter or Space opening the menu as a click does (a key in a link or a button inside it is that one's), the pointer over
 *  it, the row highlighted while hovered, pressed or its menu open. */
export const ROW_TARGET = {
  role: 'button',
  tabIndex: 0,
  onKeyDown: (e: KeyboardEvent<HTMLElement>): void => {
    if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
      e.preventDefault();
      e.currentTarget.click();
    }
  },
} as const;
export const ROW_CLASS = `${ROW_COLOR} group cursor-pointer px-4 py-2 focus-visible:outline-2 focus-visible:outline-(--color-accent)`;
/** Its menu's items: 44px tall, the touch minimum. */
export const ROW_ITEM = { className: 'min-h-11', fz: 'md' } as const;
