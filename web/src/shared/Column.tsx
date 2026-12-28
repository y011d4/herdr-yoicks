/**
 * shared/Column.tsx — what the parts of a side column share, the Desk's (desk/DeskPanel.tsx, a phone's drawer too) and the
 * right pane's (topics/Topics.tsx, pages/PageList.tsx) alike, so that the two look like one: a part's heading (Head) with a
 * button at its end (HeadButton), the line over each part but the first (PART), a row's colors (ROW_COLOR), a line that
 * opens more rows (FOLD_LINE) and what an empty list says (Note). A column's words are 16px from its edges, its rows as
 * wide as it is.
 */
import { Button, Text } from '@mantine/core';
import type { ComponentPropsWithoutRef, ReactNode } from 'react';

/** A part's heading: its `name` (none where a phone's tab says it), how many it has right after it (`n`), then the rest: what
 *  is told of them, and at its end what acts on them (`ml-auto`). */
export function Head({
  name,
  n,
  className = '',
  children,
}: {
  name?: string | false;
  n?: number;
  className?: string;
  children?: ReactNode;
}) {
  return (
    <header className={`flex h-11 shrink-0 items-center gap-2 pr-2 pl-4 ${className}`}>
      {name && (
        <Text fw={700} fz={15}>
          {name}
        </Text>
      )}
      {name && n !== undefined && (
        <Text span fz={12} c="dimmed" className="tabular-nums">
          {n}
        </Text>
      )}
      {children}
    </header>
  );
}

/** A heading's button, in words, at its end: a line tall with a mouse, 44px on a touch screen. */
export const HEAD_BUTTON = {
  size: 'compact-xs',
  className: 'ml-auto text-[12px] touch:h-11 touch:px-3 touch:text-[15px]',
} as const;
// dim words that are pressed: the text's own color meanwhile, as what is then under them is lighter
const DIM = 'text-(--color-text-dim) hover:text-(--color-text) active:text-(--color-text)';
/** One in dim words, as all but a Delete are. */
export const HeadButton = (props: Omit<ComponentPropsWithoutRef<'button'>, 'className' | 'color'>) => (
  <Button {...HEAD_BUTTON} variant="subtle" color="gray" className={`${DIM} ${HEAD_BUTTON.className}`} {...props} />
);

/** A part after another: a line across the column over it (none right under a heading, as the to-do list alone in Needs
 *  you). Within a part a line stops short of the edges (a to-do item's). */
export const PART = 'border-t border-(--color-border) [header+&]:border-t-0';

/** A row's color, under the mouse, pressed or with its menu open (style.css's --color-hover, by what the row is on), and its
 *  focus ring, inside it: it is as wide as the column. */
export const ROW_COLOR =
  'hover:bg-(--color-hover) active:bg-(--color-hover) data-expanded:bg-(--color-hover) has-data-expanded:bg-(--color-hover) focus-visible:-outline-offset-2';

/** A line that opens and shuts the rows under it: its mark (RowTouch.tsx's panelMark), then what they are. */
export const FOLD_LINE = `${DIM} flex min-h-7 items-center gap-1.5 text-[12px]`;

/** A list with nothing in it, or what its rows leave out, in words, where a row's would be. */
export const Note = ({ children }: { children: ReactNode }) => (
  <Text fz={13} c="dimmed" px={16} py={8}>
    {children}
  </Text>
);
